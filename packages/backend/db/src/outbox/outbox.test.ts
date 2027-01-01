import { describe, expect, it } from 'vitest';
import { MemoryOutbox } from './outbox.js';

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
  it('кладёт сообщение и отдаёт его ровно одному claim', () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    const message = outbox.enqueue({ topic: 'audit', payload: { id: 1 } }, time.now());

    expect(message.attempts).toBe(0);
    const first = outbox.claim(10, time.now());
    expect(first.map((item) => item.id)).toEqual([message.id]);
    expect(outbox.claim(10, time.now())).toEqual([]);
  });

  it('возвращает сообщение после lease и увеличивает attempts', () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now, leaseMs: 100 });
    const message = outbox.enqueue({ topic: 'mail', payload: null }, time.now());

    expect(outbox.claim(1, time.now())).toHaveLength(1);
    time.advance(50);
    expect(outbox.claim(1, time.now())).toEqual([]);
    time.advance(60);
    const retried = outbox.claim(1, time.now());
    expect(retried).toHaveLength(1);
    expect(retried[0]?.attempts).toBe(2);
    expect(retried[0]?.id).toBe(message.id);
  });

  it('complete убирает сообщение, fail откладывает retry', () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    const first = outbox.enqueue({ topic: 'a', payload: null }, time.now());
    const second = outbox.enqueue({ topic: 'b', payload: null }, time.now());

    outbox.complete(first.id);
    const claimed = outbox.claim(10, time.now());
    expect(claimed.map((item) => item.id)).toEqual([second.id]);

    outbox.fail(second.id, 'boom', time.now() + 500);
    expect(outbox.claim(10, time.now())).toEqual([]);
    time.advance(500);
    const retried = outbox.claim(10, time.now());
    expect(retried[0]?.lastError).toBe('boom');
  });

  it('после maxAttempts сообщение попадает в dead и не claim-ится', () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now, leaseMs: 1 });
    const message = outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 2 }, time.now());

    expect(outbox.claim(1, time.now())).toHaveLength(1);
    outbox.fail(message.id, 'first', time.now());
    expect(outbox.claim(1, time.now())).toHaveLength(1);
    outbox.fail(message.id, 'second', time.now());

    expect(outbox.claim(1, time.now())).toEqual([]);
    expect(outbox.listDead(10).map((item) => item.id)).toEqual([message.id]);
    expect(outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 1 });
  });

  it('учитывает availableAt и считает stats', () => {
    const time = clock();
    const outbox = new MemoryOutbox({ now: time.now });
    outbox.enqueue({ topic: 'later', payload: null, availableAt: time.now() + 100 }, time.now());

    expect(outbox.stats(time.now())).toEqual({ pending: 1, ready: 0, dead: 0 });
    time.advance(100);
    expect(outbox.stats(time.now())).toEqual({ pending: 1, ready: 1, dead: 0 });
  });

  it('валидирует topic и maxAttempts', () => {
    const outbox = new MemoryOutbox();
    expect(() => outbox.enqueue({ topic: '  ', payload: null })).toThrow(/topic/u);
    expect(() => outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 0 })).toThrow(
      /maxAttempts/u,
    );
  });
});
