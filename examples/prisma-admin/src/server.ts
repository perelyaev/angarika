import { createAdmin, createAdminFeature, hashAdminPassword } from '@angarika/admin/feature';
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import {
  createPostgresAdminStorage,
  createPostgresOutbox,
  createPostgresUnitOfWork,
  prismaOutboxInTransaction,
  createPrismaUnitOfWork,
  prismaIdempotencyInTransaction,
} from '@angarika/postgres';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { z } from 'zod';
import { PrismaClient } from './generated/prisma/client.js';

/**
 * Prisma + админка на PostgreSQL.
 *
 * Показывает три вещи, которые обычно собирают вручную:
 *  1. админка хранит сессии/аудит/пользователей в PostgreSQL, а не в SQLite;
 *  2. `PrismaUnitOfWork` держит «команду + outbox» в одной транзакции и
 *     отдаёт `tx`, чтобы записи приложения шли туда же;
 *  3. outbox-воркер работает отдельными короткими транзакциями.
 *
 * Запуск:
 *   DATABASE_URL=postgres://user:pass@127.0.0.1:5432/app \
 *   ADMIN_PASSWORD=... npm run dev
 */

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';

const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

// Админка: сессии, аудит, пользователи и MFA — в PostgreSQL через порты.
const adminStorage = await createPostgresAdminStorage(pool);

const passwordHash =
  process.env.ADMIN_PASSWORD_HASH ??
  (process.env.ADMIN_PASSWORD === undefined
    ? undefined
    : await hashAdminPassword(process.env.ADMIN_PASSWORD));

const admin = createAdmin({
  allowedOrigins: (process.env.ADMIN_ORIGINS ?? 'http://127.0.0.1:3000')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== ''),
  secureCookies: process.env.ADMIN_SECURE_COOKIES !== 'false',
  storage: adminStorage,
  // Транзакции админки идут через тот же пул.
  transaction: createPostgresUnitOfWork({ pool }),
  ...(passwordHash === undefined ? {} : { passwordHash }),
  app: { name: 'prisma-admin-example', version: '0.0.0' },
});

// Outbox-воркер: вне транзакции, отдельными запросами.
const outbox = await createPostgresOutbox(pool);

// «Команда + outbox» в одной транзакции Prisma. `tx` в контексте — это
// клиент транзакции, через него пишутся доменные модели.
const unitOfWork = createPrismaUnitOfWork({
  prisma,
  outbox: prismaOutboxInTransaction(),
  idempotency: prismaIdempotencyInTransaction(),
});

const Note = z.object({ text: z.string().min(1).max(500) });

const app = createApp()
  .get('/health', () => ({ ok: true }))

  // Доменная команда: запись модели и outbox-сообщение атомарны.
  .post('/notes', {
    body: Note,
    handler: async (ctx) => {
      const id = crypto.randomUUID();
      const message = await unitOfWork.run(async ({ tx, outbox: txOutbox }) => {
        await tx.$executeRawUnsafe(
          'INSERT INTO "Note" (id, text) VALUES ($1, $2)',
          id,
          ctx.body.text,
        );
        return txOutbox.enqueue({ topic: 'note.created', payload: { id, text: ctx.body.text } });
      });
      return { id, outboxId: message.id };
    },
  })

  .get('/notes', async () => {
    const rows = await prisma.$queryRawUnsafe<{ id: string; text: string }[]>(
      'SELECT id, text FROM "Note" ORDER BY "createdAt" DESC LIMIT 50',
    );
    return { items: rows };
  })

  // Воркер: забирает сообщения короткими транзакциями.
  .post('/outbox/drain', async () => {
    const claimed = await outbox.claim(10);
    for (const message of claimed) {
      console.log(`outbox: ${message.topic} ${message.id}`);
      await outbox.complete(message.id);
    }
    return { drained: claimed.length, stats: await outbox.stats() };
  });

// Админка монтируется фичей: /admin/api/* — JSON API, /admin/* — консоль.
app.mount(createAdminFeature({ basePath: '/admin/api' }), { admin });

const port = Number(process.env.PORT ?? 3000);
const server = serve(app, { port });
await server.ready();
console.log(`prisma-admin example: http://127.0.0.1:${String(port)}`);
console.log(`console: http://127.0.0.1:${String(port)}/admin/`);

const stop = async (): Promise<void> => {
  const result = await server.shutdown();
  admin.close();
  await prisma.$disconnect();
  await pool.end();
  process.exit(result === 'drained' ? 0 : 1);
};

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
