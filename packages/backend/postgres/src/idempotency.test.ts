import { PGlite } from '@electric-sql/pglite';
import { describeIdempotencyContract } from '@angarika/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresIdempotencyStore, type PostgresIdempotencyStore } from './idempotency.js';

describeIdempotencyContract('PostgresIdempotencyStore', {
  create: async () => {
    const db = new PGlite();
    return createPostgresIdempotencyStore(db);
  },
});

const TABLE = 'idempotency_contract';

describe('PostgresIdempotencyStore', () => {
  const db = new PGlite();
  let store: PostgresIdempotencyStore;

  beforeAll(async () => {
    store = await createPostgresIdempotencyStore(db, { table: TABLE });
  });

  afterAll(async () => {
    await db.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await db.close();
  });

  it('started → complete → replay', async () => {
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k1',
        requestHash: 'h',
        now: 1_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'started' });
    await store.complete({ scope: 'cmd', key: 'k1', response: { ok: true } });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k1',
        requestHash: 'h',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'replay', response: { ok: true } });
  });

  it('conflict / in_progress / failed', async () => {
    await store.begin({ scope: 'cmd', key: 'k2', requestHash: 'a', now: 1_000, expiresAt: 10_000 });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k2',
        requestHash: 'b',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k2',
        requestHash: 'a',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'in_progress' });

    await store.fail('cmd', 'k2');
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k2',
        requestHash: 'a',
        now: 3_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'started' });
    await store.complete({ scope: 'cmd', key: 'k2', response: null });
  });

  it('истёкшие записи удаляются и prune считает', async () => {
    await store.begin({ scope: 'cmd', key: 'old', requestHash: 'h', now: 1_000, expiresAt: 2_000 });
    await store.begin({ scope: 'cmd', key: 'new', requestHash: 'h', now: 1_000, expiresAt: 9_000 });

    expect(await store.prune(3_000)).toBe(1);
    expect(await store.get('cmd', 'old')).toBeUndefined();
    expect(await store.get('cmd', 'new')).toBeDefined();
    await store.complete({ scope: 'cmd', key: 'new', response: null });
  });
});
