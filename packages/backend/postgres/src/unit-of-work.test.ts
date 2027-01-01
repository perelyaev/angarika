import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresIdempotencyStore } from './idempotency.js';
import { createPostgresOutbox, type PostgresOutbox } from './outbox.js';
import { PostgresUnitOfWork } from './unit-of-work.js';

describe('PostgresUnitOfWork', () => {
  const db = new PGlite();
  let outbox: PostgresOutbox;
  let unitOfWork: PostgresUnitOfWork;

  beforeAll(async () => {
    outbox = await createPostgresOutbox(db, { now: () => 1_000 });
    unitOfWork = new PostgresUnitOfWork({
      pool: db,
      outbox,
      idempotency: await createPostgresIdempotencyStore(db),
    });
  });

  afterAll(async () => {
    await db.query('DROP TABLE IF EXISTS angarika_outbox');
    await db.query('DROP TABLE IF EXISTS angarika_idempotency');
    await db.close();
  });

  it('commit сохраняет outbox-сообщение', async () => {
    await unitOfWork.run(async ({ outbox: tx }) => {
      await tx.enqueue({ topic: 'audit', payload: null }, 1_000);
    });
    expect(await outbox.stats(1_000)).toMatchObject({ pending: 1 });
  });

  it('ошибка пробрасывается', async () => {
    await expect(unitOfWork.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  });
});
