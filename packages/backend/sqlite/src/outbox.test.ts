import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteOutbox } from './outbox.js';

function clock(start = 1_000) {
  let value = start;
  return {
    now: () => value,
    advance(ms: number): void {
      value += ms;
    },
  };
}

describe('SqliteOutbox', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('кладёт сообщение, claim резервирует его и complete удаляет', () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now });
    const message = outbox.enqueue({ topic: 'audit', payload: { id: 1 } }, time.now());

    const claimed = outbox.claim(10, time.now());
    expect(claimed.map((item) => item.id)).toEqual([message.id]);
    expect(outbox.claim(10, time.now())).toEqual([]);

    outbox.complete(message.id);
    expect(outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 0 });
  });

  it('fail откладывает retry, lease истекáет и сообщение возвращается', () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now, leaseMs: 100 });
    const message = outbox.enqueue({ topic: 'mail', payload: null }, time.now());

    outbox.claim(1, time.now());
    outbox.fail(message.id, 'boom', time.now() + 50);
    expect(outbox.claim(1, time.now())).toEqual([]);
    time.advance(50);
    const retried = outbox.claim(1, time.now());
    expect(retried[0]?.lastError).toBe('boom');
    expect(retried[0]?.attempts).toBe(2);
  });

  it('maxAttempts переводит сообщение в dead', () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now, leaseMs: 1 });
    const message = outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 2 }, time.now());

    outbox.claim(1, time.now());
    outbox.fail(message.id, 'one', time.now());
    outbox.claim(1, time.now());
    outbox.fail(message.id, 'two', time.now());

    expect(outbox.claim(1, time.now())).toEqual([]);
    expect(outbox.listDead(10).map((item) => item.id)).toEqual([message.id]);
    expect(outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 1 });
  });
});
