import { PGlite } from '@electric-sql/pglite';
import { describeOutboxContract } from '@angarika/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresOutbox, type PostgresOutbox } from './outbox.js';

describeOutboxContract('PostgresOutbox', {
  create: async () => {
    const db = new PGlite();
    return createPostgresOutbox(db, { leaseMs: 100 });
  },
});

const TABLE = 'outbox_contract';

function clock(start = 1_000) {
  let value = start;
  return {
    now: () => value,
    advance(ms: number): void {
      value += ms;
    },
  };
}

describe('PostgresOutbox', () => {
  const db = new PGlite();
  let outbox: PostgresOutbox;

  beforeAll(async () => {
    outbox = await createPostgresOutbox(db, {
      table: TABLE,
      now: () => 1_000,
      leaseMs: 100,
    });
  });

  afterAll(async () => {
    await db.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await db.close();
  });

  it('enqueue → claim → complete', async () => {
    const time = clock();
    const message = await outbox.enqueue({ topic: 'audit', payload: { id: 1 } }, time.now());
    const claimed = await outbox.claim(10, time.now());
    expect(claimed.map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.claim(10, time.now())).toEqual([]);

    await outbox.complete(message.id);
    expect(await outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 0 });
  });

  it('fail откладывает retry, lease истекáет', async () => {
    const time = clock(2_000);
    const message = await outbox.enqueue({ topic: 'mail', payload: null }, time.now());
    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'boom', time.now() + 50);
    expect(await outbox.claim(1, time.now())).toEqual([]);
    time.advance(50);
    const retried = await outbox.claim(1, time.now());
    expect(retried[0]?.lastError).toBe('boom');
    expect(retried[0]?.attempts).toBe(2);
    await outbox.complete(message.id);
  });

  it('maxAttempts переводит в dead', async () => {
    const time = clock(3_000);
    const message = await outbox.enqueue({ topic: 'x', payload: null, maxAttempts: 2 }, time.now());
    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'one', time.now());
    await outbox.claim(1, time.now());
    await outbox.fail(message.id, 'two', time.now());

    expect(await outbox.claim(1, time.now())).toEqual([]);
    expect((await outbox.listDead(10)).map((item) => item.id)).toEqual([message.id]);
    expect(await outbox.stats(time.now())).toEqual({ pending: 0, ready: 0, dead: 1 });
    await outbox.complete(message.id);
  });
});
