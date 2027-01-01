import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteIdempotencyStore } from './idempotency.js';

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

  it('стартует, сохраняет ответ и отдаёт replay', () => {
    expect(
      store.begin({ scope: 'cmd', key: 'k', requestHash: 'h', now: 1_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'started' });
    store.complete({ scope: 'cmd', key: 'k', response: { ok: true } });
    expect(
      store.begin({ scope: 'cmd', key: 'k', requestHash: 'h', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'replay', response: { ok: true } });
  });

  it('различает conflict и in_progress, failed разрешает повтор', () => {
    store.begin({ scope: 'cmd', key: 'k', requestHash: 'a', now: 1_000, expiresAt: 10_000 });
    expect(
      store.begin({ scope: 'cmd', key: 'k', requestHash: 'b', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'conflict' });
    expect(
      store.begin({ scope: 'cmd', key: 'k', requestHash: 'a', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'in_progress' });

    store.fail('cmd', 'k');
    expect(
      store.begin({ scope: 'cmd', key: 'k', requestHash: 'a', now: 3_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'started' });
  });

  it('истёкшая запись удаляется, prune считает удалённые', () => {
    store.begin({ scope: 'cmd', key: 'old', requestHash: 'h', now: 1_000, expiresAt: 2_000 });
    store.begin({ scope: 'cmd', key: 'new', requestHash: 'h', now: 1_000, expiresAt: 9_000 });

    expect(store.prune(3_000)).toBe(1);
    expect(store.get('cmd', 'old')).toBeUndefined();
    expect(store.get('cmd', 'new')).toBeDefined();
  });
});
