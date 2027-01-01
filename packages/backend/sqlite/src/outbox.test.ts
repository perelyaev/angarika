import { DatabaseSync } from 'node:sqlite';
import { describeOutboxContract } from '@angarika/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteOutbox } from './outbox.js';

let contractDb: DatabaseSync | undefined;
describeOutboxContract('SqliteOutbox', {
  create: () => {
    contractDb = new DatabaseSync(':memory:');
    return new SqliteOutbox({ db: contractDb, leaseMs: 100 });
  },
  cleanup: () => {
    contractDb?.close();
    contractDb = undefined;
  },
});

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

  it('кладёт сообщение, claim резервирует его и complete удаляет', async () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now });
    const message = await outbox.enqueue({ topic: 'audit', payload: { id: 1 } }, time.now());

    const claimed = await outbox.claim(10, time.now());
    expect(claimed.map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.claim(10, time.now())).toEqual([]);

    await outbox.complete(message.id);
    expect(await outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 0 });
  });

  it('fail откладывает retry, lease истекáет и сообщение возвращается', async () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now, leaseMs: 100 });
    const message = await outbox.enqueue({ topic: 'mail', payload: null }, time.now());

    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'boom', time.now() + 50);
    expect(await outbox.claim(1, time.now())).toEqual([]);
    time.advance(50);
    const retried = await outbox.claim(1, time.now());
    expect(retried[0]?.lastError).toBe('boom');
    expect(retried[0]?.attempts).toBe(2);
  });

  it('maxAttempts переводит сообщение в dead', async () => {
    const time = clock();
    const outbox = new SqliteOutbox({ db, now: time.now, leaseMs: 1 });
    const message = await outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 2 }, time.now());

    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'one', time.now());
    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'two', time.now());

    expect(await outbox.claim(1, time.now())).toEqual([]);
    expect((await outbox.listDead(10)).map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 1 });
  });
});
