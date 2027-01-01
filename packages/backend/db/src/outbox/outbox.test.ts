import { describe, expect, it } from 'vitest';
import { describeOutboxContract } from '@angarika/testing';
import { MemoryOutbox } from './outbox.js';

describeOutboxContract('MemoryOutbox', { create: () => new MemoryOutbox() });

function clock(start = 1_000) {
  let value = start;
  return {
    now: () => value,
    advance(ms: number): void {
      value += ms;
    },
  };
}

describe('MemoryOutbox', () => {
  it('кладёт сообщение и отдаёт его ровно одному claim', async () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    const message = await outbox.enqueue({ topic: 'audit', payload: { id: 1 } }, time.now());

    expect(message.attempts).toBe(0);
    const first = await outbox.claim(10, time.now());
    expect(first.map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.claim(10, time.now())).toEqual([]);
  });

  it('возвращает сообщение после lease и увеличивает attempts', async () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now, leaseMs: 100 });
    const message = await outbox.enqueue({ topic: 'mail', payload: null }, time.now());

    expect(await outbox.claim(1, time.now())).toHaveLength(1);
    time.advance(50);
    expect(await outbox.claim(1, time.now())).toEqual([]);
    time.advance(60);
    const retried = await outbox.claim(1, time.now());
    expect(retried).toHaveLength(1);
    expect(retried[0]?.attempts).toBe(2);
    expect(retried[0]?.id).toBe(message.id);
  });

  it('complete убирает сообщение, fail откладывает retry', async () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    const first = await outbox.enqueue({ topic: 'a', payload: null }, time.now());
    const second = await outbox.enqueue({ topic: 'b', payload: null }, time.now());

    await outbox.complete(first.id);
    const claimed = await outbox.claim(10, time.now());
    expect(claimed.map((item) => item.id)).toEqual([second.id]);

    await outbox.fail(second.id, 'boom', time.now() + 500);
    expect(await outbox.claim(10, time.now())).toEqual([]);
    time.advance(500);
    const retried = await outbox.claim(10, time.now());
    expect(retried[0]?.lastError).toBe('boom');
  });

  it('после maxAttempts сообщение попадает в dead и не claim-ится', async () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now, leaseMs: 1 });
    const message = await outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 2 }, time.now());

    expect(await outbox.claim(1, time.now())).toHaveLength(1);
    await outbox.fail(message.id, 'first', time.now());
    expect(await outbox.claim(1, time.now())).toHaveLength(1);
    await outbox.fail(message.id, 'second', time.now());

    expect(await outbox.claim(1, time.now())).toEqual([]);
    expect((await outbox.listDead(10)).map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 1 });
  });

  it('учитывает availableAt и считает stats', async () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    await outbox.enqueue(
      { topic: 'later', payload: null, availableAt: time.now() + 100 },
      time.now(),
    );

    expect(await outbox.stats(time.now())).toEqual({ pending: 1, ready: 0, dead: 0 });
    time.advance(100);
    expect(await outbox.stats(time.now())).toEqual({ pending: 1, ready: 1, dead: 0 });
  });

  it('валидирует topic и maxAttempts', async () => {
    const outbox = new MemoryOutbox();
    await expect(outbox.enqueue({ topic: '  ', payload: null })).rejects.toThrow(/topic/u);
    await expect(outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 0 })).rejects.toThrow(
      /maxAttempts/u,
    );
  });
});
