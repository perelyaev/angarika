import { describe, expect, it } from 'vitest';
import { MemoryIdempotencyStore } from '../idempotency/idempotency.js';
import { MemoryOutbox } from '../outbox/outbox.js';
import { MemoryUnitOfWork } from './unit-of-work.js';

describe('MemoryUnitOfWork', () => {
  it('передаёт outbox/idempotency и возвращает результат', async () => {
    const outbox = new MemoryOutbox({ now: () => 1_000 });
    const idempotency = new MemoryIdempotencyStore();
    const uow = new MemoryUnitOfWork({ outbox, idempotency });

    const result = await uow.run(async ({ outbox: txOutbox, idempotency: txIdem }) => {
      await txOutbox.enqueue({ topic: 'audit', payload: { ok: true } }, 1_000);
      await txIdem.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'h',
        now: 1_000,
        expiresAt: 5_000,
      });
      await txIdem.complete({ scope: 'cmd', key: 'k', response: null });
      return 'done';
    });

    expect(result).toBe('done');
    expect(await outbox.stats(1_000)).toMatchObject({ pending: 1 });
    expect(await idempotency.get('cmd', 'k')).toMatchObject({ status: 'completed' });
  });

  it('пробрасывает ошибку', async () => {
    const uow = new MemoryUnitOfWork({
      outbox: new MemoryOutbox(),
      idempotency: new MemoryIdempotencyStore(),
    });
    await expect(uow.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  });
});
