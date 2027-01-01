import { describe, expect, it } from 'vitest';
import { MemoryIdempotencyStore } from './idempotency.js';

describe('MemoryIdempotencyStore', () => {
  it('стартует запись, сохраняет ответ и отдаёт replay для того же hash', () => {
    const store = new MemoryIdempotencyStore();
    const first = store.begin({
      scope: 'command',
      key: 'k1',
      requestHash: 'hash',
      now: 1_000,
      expiresAt: 10_000,
    });
    expect(first).toEqual({ kind: 'started' });

    store.complete({ scope: 'command', key: 'k1', response: { ok: true } });
    expect(
      store.begin({
        scope: 'command',
        key: 'k1',
        requestHash: 'hash',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'replay', response: { ok: true } });
  });

  it('другой requestHash — конфликт, не завершённая запись — in_progress', () => {
    const store = new MemoryIdempotencyStore();
    store.begin({ scope: 's', key: 'k', requestHash: 'a', now: 1_000, expiresAt: 10_000 });

    expect(
      store.begin({ scope: 's', key: 'k', requestHash: 'b', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'conflict' });
    expect(
      store.begin({ scope: 's', key: 'k', requestHash: 'a', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'in_progress' });
  });

  it('failed разрешает повторный старт, completed — нет', () => {
    const store = new MemoryIdempotencyStore();
    store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 1_000, expiresAt: 10_000 });
    store.fail('s', 'k');
    expect(
      store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'started' });

    store.complete({ scope: 's', key: 'k', response: null });
    expect(
      store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 3_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'replay', response: null });
  });

  it('истёкшая запись удаляется и не блокирует', () => {
    const store = new MemoryIdempotencyStore();
    store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 1_000, expiresAt: 2_000 });

    expect(
      store.begin({ scope: 's', key: 'k', requestHash: 'other', now: 2_000, expiresAt: 5_000 }),
    ).toEqual({ kind: 'started' });
  });

  it('prune удаляет только истёкшие записи', () => {
    const store = new MemoryIdempotencyStore();
    store.begin({ scope: 's', key: 'old', requestHash: 'h', now: 1_000, expiresAt: 2_000 });
    store.begin({ scope: 's', key: 'new', requestHash: 'h', now: 1_000, expiresAt: 9_000 });

    expect(store.prune(3_000)).toBe(1);
    expect(store.get('s', 'old')).toBeUndefined();
    expect(store.get('s', 'new')).toBeDefined();
  });
});
