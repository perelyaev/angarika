import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import {
  createPostgresIdempotencyStore,
  createPostgresOutbox,
  createPostgresStorage,
  createPostgresUnitOfWork,
} from '@angarika/postgres';
import pg from 'pg';
import { z } from 'zod';

/**
 * PostgreSQL-пример: `StoragePort`, outbox и транзакционная граница
 * «команда + сообщение» на одном соединении.
 *
 * Запуск:
 *   DATABASE_URL=postgres://user:pass@127.0.0.1:5432/app npm run dev
 *
 * Без PostgreSQL можно взять PGlite (WASM): у него нет `connect`, и
 * транзакция идёт на единственной сессии.
 */

const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  max: 10,
});

// StoragePort: KV с TTL. Таблица создаётся идемпотентно.
const storage = await createPostgresStorage(pool);

// Outbox нужен воркеру — он работает вне транзакции. Idempotency создаётся
// здесь же, чтобы таблица существовала до первого `run`.
const outbox = await createPostgresOutbox(pool);
await createPostgresIdempotencyStore(pool);

// Транзакция берёт выделенное соединение пула: иначе BEGIN и COMMIT ушли бы
// на разные соединения, и откат не убрал бы outbox-сообщение.
const unitOfWork = createPostgresUnitOfWork({ pool });

const Note = z.object({ text: z.string().min(1).max(500) });
const KvValue = z.object({ value: z.unknown() });

const app = createApp()
  .get('/health', () => ({ ok: true }))

  // KV: значение живёт 60 секунд.
  .get('/kv/:key', async (ctx) => {
    const value = await storage.get(ctx.params.key);
    return value === undefined ? { found: false } : { found: true, value };
  })
  .put('/kv/:key', {
    body: KvValue,
    handler: async (ctx) => {
      await storage.set(ctx.params.key, ctx.body.value, { ttlMs: 60_000 });
      return { ok: true };
    },
  })

  // Команда + outbox в одной транзакции: либо обе записи, либо ни одной.
  .post('/notes', {
    body: Note,
    handler: async (ctx) => {
      const id = crypto.randomUUID();
      const message = await unitOfWork.run(({ outbox: tx }) =>
        tx.enqueue({ topic: 'note.created', payload: { id, text: ctx.body.text } }),
      );
      return { id, outboxId: message.id };
    },
  })

  // Идемпотентная команда: повтор с тем же ключом не создаёт второе сообщение.
  .post('/notes/:key', {
    body: Note,
    handler: async (ctx) => {
      const key = ctx.params.key;
      const requestHash = ctx.body.text;
      const result = await unitOfWork.run(async ({ outbox: tx, idempotency: idem }) => {
        const begun = await idem.begin({
          scope: 'note',
          key,
          requestHash,
          expiresAt: Date.now() + 60_000,
        });
        if (begun.kind === 'replay') return { kind: 'replay', response: begun.response };
        if (begun.kind === 'conflict') return { kind: 'conflict' };
        if (begun.kind === 'in_progress') return { kind: 'in_progress' };

        const id = crypto.randomUUID();
        await tx.enqueue({ topic: 'note.created', payload: { id, text: requestHash } });
        const response = { id };
        await idem.complete({ scope: 'note', key, response });
        return { kind: 'started', response };
      });
      return result;
    },
  })

  // Воркер: забирает сообщения отдельными короткими транзакциями.
  .post('/outbox/drain', async () => {
    const claimed = await outbox.claim(10);
    for (const message of claimed) {
      console.log(`outbox: ${message.topic} ${message.id}`);
      await outbox.complete(message.id);
    }
    return { drained: claimed.length, stats: await outbox.stats() };
  });

const port = Number(process.env.PORT ?? 3000);
const server = serve(app, { port });
await server.ready();
console.log(`postgres example: http://127.0.0.1:${String(port)}`);

const stop = async (): Promise<void> => {
  const result = await server.shutdown();
  await pool.end();
  process.exit(result === 'drained' ? 0 : 1);
};

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
