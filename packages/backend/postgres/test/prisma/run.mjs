/**
 * Интеграционный сценарий Prisma-адаптера на настоящем PostgreSQL.
 *
 * Запуск: `pnpm test:prisma` из `packages/backend/postgres`.
 * Нужен `DATABASE_URL` (или локальный Postgres на 127.0.0.1:55432) и
 * сгенерированный клиент (`pnpm prisma:generate`).
 *
 * Проверяет то, что нельзя проверить на PGlite: реальные транзакции Prisma,
 * откат при ошибке и «команда + outbox» в одной транзакции.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createPrismaIdempotencyStore,
  createPrismaOutbox,
  createPrismaUnitOfWork,
  createPostgresIdempotencyStore,
  createPostgresOutbox,
  createPostgresUnitOfWork,
  prismaIdempotencyInTransaction,
  prismaOutboxInTransaction,
} from '../../src/index.js';

const url =
  process.env['DATABASE_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:55432/angarika_test';
const suffix = randomUUID().slice(0, 8);
const outboxTable = `t_outbox_${suffix}`;
const idempotencyTable = `t_idem_${suffix}`;
const notesTable = `t_notes_${suffix}`;

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log(`  ok   ${name}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}`);
}

/**
 * «Команда» приложения: пишет в ту же транзакцию, что и outbox.
 * Без явного tx Prisma выполнила бы INSERT вне транзакции — именно так
 * ошибка в UnitOfWork осталась бы незамеченной.
 */
function txCommand(tx, id, text) {
  return tx.$executeRawUnsafe(`INSERT INTO ${notesTable} (id, text) VALUES ($1, $2)`, id, text);
}

async function main() {
  const outbox = await createPrismaOutbox(prisma, { table: outboxTable });
  const idempotency = await createPrismaIdempotencyStore(prisma, { table: idempotencyTable });
  const unitOfWork = createPrismaUnitOfWork({
    prisma,
    outbox: prismaOutboxInTransaction({ table: outboxTable }),
    idempotency: prismaIdempotencyInTransaction({ table: idempotencyTable }),
  });

  await prisma.$executeRawUnsafe(
    `CREATE TABLE IF NOT EXISTS ${notesTable} (id TEXT PRIMARY KEY, text TEXT NOT NULL)`,
  );

  console.log('Prisma outbox/idempotency/UnitOfWork на PostgreSQL');

  // 1. Обычный путь: команда + outbox в одной транзакции.
  const message = await unitOfWork.run(async (ctx) => {
    // Запись «команды» идёт через тот же tx, иначе она не в транзакции.
    await txCommand(ctx.tx, 'n1', 'first');
    return ctx.outbox.enqueue({ topic: 'note.created', payload: { id: 'n1' } });
  });
  check('enqueue вернул сообщение', message.topic === 'note.created');
  const afterCommit = await outbox.stats();
  check('после commit сообщение в outbox', afterCommit.pending === 1, JSON.stringify(afterCommit));

  // 2. Откат: ошибка внутри work не оставляет ни заметки, ни сообщения.
  let threw = false;
  try {
    await unitOfWork.run(async (ctx) => {
      await txCommand(ctx.tx, 'n2', 'rollback');
      await ctx.outbox.enqueue({ topic: 'note.created', payload: { id: 'n2' } });
      throw new Error('boom');
    });
  } catch {
    threw = true;
  }
  check('ошибка проброшена наружу', threw);
  const noteRows = await prisma.$queryRawUnsafe(`SELECT id FROM ${notesTable} WHERE id = 'n2'`);
  check('заметка откатилась', noteRows.length === 0);
  const afterRollback = await outbox.stats();
  check('сообщение откатилось', afterRollback.pending === 1, JSON.stringify(afterRollback));

  // 3. claim/complete — обычный жизненный цикл.
  const claimed = await outbox.claim(10);
  check('claim отдал сообщение', claimed.length === 1 && claimed[0].id === message.id);
  await outbox.complete(message.id);
  const afterComplete = await outbox.stats();
  check('после complete очередь пуста', afterComplete.pending === 0, JSON.stringify(afterComplete));

  // 4. Идемпотентность: повтор с тем же ключом и hash — replay.
  const key = `k-${suffix}`;
  const first = await idempotency.begin({
    scope: 'cmd',
    key,
    requestHash: 'h1',
    expiresAt: Date.now() + 60_000,
  });
  check('первый begin — started', first.kind === 'started', first.kind);
  await idempotency.complete({ scope: 'cmd', key, response: { ok: true } });
  const replay = await idempotency.begin({
    scope: 'cmd',
    key,
    requestHash: 'h1',
    expiresAt: Date.now() + 60_000,
  });
  check('повтор — replay с ответом', replay.kind === 'replay' && replay.response?.ok === true);
  const conflict = await idempotency.begin({
    scope: 'cmd',
    key,
    requestHash: 'h2',
    expiresAt: Date.now() + 60_000,
  });
  check('другой hash — conflict', conflict.kind === 'conflict', conflict.kind);

  // 5. Идемпотентность внутри транзакции откатывается вместе с командой.
  const key2 = `k2-${suffix}`;
  try {
    await unitOfWork.run(async (ctx) => {
      await ctx.idempotency.begin({
        scope: 'cmd',
        key: key2,
        requestHash: 'h',
        expiresAt: Date.now() + 60_000,
      });
      throw new Error('abort');
    });
  } catch {
    // ожидаемо
  }
  const orphan = await idempotency.get('cmd', key2);
  check('запись идемпотентности откатилась', orphan === undefined, JSON.stringify(orphan));

  // 6. Dead letter: исчерпанные попытки видны в listDead.
  const dead = await outbox.enqueue({ topic: 'note.dead', payload: {}, maxAttempts: 1 });
  const [deadClaimed] = await outbox.claim(10);
  await outbox.fail(deadClaimed.id, 'always fails', Date.now());
  const deadList = await outbox.listDead(10);
  check(
    'dead letter найден',
    deadList.some((item) => item.id === dead.id),
    JSON.stringify(deadList),
  );

  // 7. PostgresUnitOfWork на настоящем pg.Pool: транзакция обязана идти на
  // одном соединении. Если BEGIN/COMMIT разъезжаются по соединениям пула,
  // откат не убирает outbox-сообщение — проверяем именно это.
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const poolOutboxTable = `t_pool_outbox_${suffix}`;
  const poolIdemTable = `t_pool_idem_${suffix}`;
  try {
    const poolOutbox = await createPostgresOutbox(pool, { table: poolOutboxTable });
    const poolIdempotency = await createPostgresIdempotencyStore(pool, { table: poolIdemTable });
    const poolUnitOfWork = createPostgresUnitOfWork({
      pool,
      outbox: { table: poolOutboxTable },
      idempotency: { table: poolIdemTable },
    });

    await poolUnitOfWork.run(async ({ outbox: tx }) => {
      await tx.enqueue({ topic: 'pool.commit', payload: {} });
    });
    const afterPoolCommit = await poolOutbox.stats();
    check(
      'pg.Pool: commit сохраняет сообщение',
      afterPoolCommit.pending === 1,
      JSON.stringify(afterPoolCommit),
    );

    let poolThrew = false;
    try {
      await poolUnitOfWork.run(async ({ outbox: tx }) => {
        await tx.enqueue({ topic: 'pool.rollback', payload: {} });
        throw new Error('boom');
      });
    } catch {
      poolThrew = true;
    }
    check('pg.Pool: ошибка проброшена', poolThrew);
    const afterPoolRollback = await poolOutbox.stats();
    check(
      'pg.Pool: откат не оставляет сообщение',
      afterPoolRollback.pending === 1,
      JSON.stringify(afterPoolRollback),
    );

    // Соединение вернулось в пул рабочим: следующая транзакция проходит.
    await poolUnitOfWork.run(async ({ outbox: tx }) => {
      await tx.enqueue({ topic: 'pool.after', payload: {} });
    });
    const afterPoolRecovery = await poolOutbox.stats();
    check(
      'pg.Pool: пул рабочих соединений',
      afterPoolRecovery.pending === 2,
      JSON.stringify(afterPoolRecovery),
    );
  } finally {
    await pool.query(`DROP TABLE IF EXISTS ${poolOutboxTable}`);
    await pool.query(`DROP TABLE IF EXISTS ${poolIdemTable}`);
    await pool.end();
  }

  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${notesTable}`);
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${outboxTable}`);
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${idempotencyTable}`);
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error('prisma: сценарий упал:', error);
} finally {
  await prisma.$disconnect();
}

if (failures > 0) {
  console.error(`prisma: ${failures} проверок не прошло`);
  process.exitCode = 1;
} else {
  console.log('prisma: все проверки прошли');
}
