import { DatabaseSync } from 'node:sqlite';
import { describeIdempotencyContract } from '@angarika/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteIdempotencyStore } from './idempotency.js';

let contractDb: DatabaseSync | undefined;
describeIdempotencyContract('SqliteIdempotencyStore', {
  create: () => {
    contractDb = new DatabaseSync(':memory:');
    return new SqliteIdempotencyStore({ db: contractDb });
  },
  cleanup: () => {
    contractDb?.close();
    contractDb = undefined;
  },
});

describe('SqliteIdempotencyStore', () => {
  let db: DatabaseSync;
  let store: SqliteIdempotencyStore;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    store = new SqliteIdempotencyStore({ db });
  });

  afterEach(() => {
    db.close();
  });

  it('стартует, сохраняет ответ и отдаёт replay', async () => {
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'h',
        now: 1_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'started' });
    await store.complete({ scope: 'cmd', key: 'k', response: { ok: true } });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'h',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'replay', response: { ok: true } });
  });

  it('различает conflict и in_progress, failed разрешает повтор', async () => {
    await store.begin({ scope: 'cmd', key: 'k', requestHash: 'a', now: 1_000, expiresAt: 10_000 });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'b',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'a',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'in_progress' });

    await store.fail('cmd', 'k');
    expect(
      await store.begin({
        scope: 'cmd',
        key: 'k',
        requestHash: 'a',
        now: 3_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'started' });
  });

  it('истёкшая запись удаляется, prune считает удалённые', async () => {
    await store.begin({ scope: 'cmd', key: 'old', requestHash: 'h', now: 1_000, expiresAt: 2_000 });
    await store.begin({ scope: 'cmd', key: 'new', requestHash: 'h', now: 1_000, expiresAt: 9_000 });

    expect(await store.prune(3_000)).toBe(1);
    expect(await store.get('cmd', 'old')).toBeUndefined();
    expect(await store.get('cmd', 'new')).toBeDefined();
  });
});
