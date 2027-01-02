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
    unitOfWork = new PostgresUnitOfWork({ pool: db });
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

  it('откат не оставляет outbox-сообщение', async () => {
    const before = await outbox.stats(1_000);
    await expect(
      unitOfWork.run(async ({ outbox: tx }) => {
        await tx.enqueue({ topic: 'rollback', payload: null }, 1_000);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    // Сообщение откатилось вместе с транзакцией: счётчик не вырос.
    expect(await outbox.stats(1_000)).toEqual(before);
  });

  it('откат не оставляет запись идемпотентности', async () => {
    const key = 'rollback-key';
    await expect(
      unitOfWork.run(async ({ idempotency }) => {
        await idempotency.begin({
          scope: 'cmd',
          key,
          requestHash: 'h',
          expiresAt: 60_000,
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const store = await createPostgresIdempotencyStore(db);
    await expect(store.get('cmd', key)).resolves.toBeUndefined();
  });

  it('после отката транзакция снова рабочая', async () => {
    await unitOfWork.run(async ({ outbox: tx }) => {
      await tx.enqueue({ topic: 'after-rollback', payload: null }, 1_000);
    });
    const stats = await outbox.stats(1_000);
    expect(stats.pending).toBeGreaterThan(0);
  });

  it('вложенный run отклоняется', async () => {
    await expect(
      unitOfWork.run(() => unitOfWork.run(() => Promise.resolve(undefined))),
    ).rejects.toThrow('вложенные транзакции');
  });
});
