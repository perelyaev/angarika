import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteIdempotencyStore } from './idempotency.js';
import { SqliteOutbox } from './outbox.js';
import { SqliteUnitOfWork } from './unit-of-work.js';

describe('SqliteUnitOfWork', () => {
  let db: DatabaseSync;
  let outbox: SqliteOutbox;
  let unitOfWork: SqliteUnitOfWork;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    outbox = new SqliteOutbox({ db, now: () => 1_000 });
    unitOfWork = new SqliteUnitOfWork({
      db,
      outbox,
      idempotency: new SqliteIdempotencyStore({ db }),
    });
  });

  afterEach(() => {
    db.close();
  });

  it('commit сохраняет outbox-сообщение', async () => {
    await unitOfWork.run(async ({ outbox: tx }) => {
      await tx.enqueue({ topic: 'audit', payload: null }, 1_000);
    });
    expect(await outbox.stats(1_000)).toMatchObject({ pending: 1 });
  });

  it('rollback отменяет запись', async () => {
    await expect(
      unitOfWork.run(async ({ outbox: tx }) => {
        await tx.enqueue({ topic: 'audit', payload: null }, 1_000);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await outbox.stats(1_000)).toMatchObject({ pending: 0 });
  });
});
