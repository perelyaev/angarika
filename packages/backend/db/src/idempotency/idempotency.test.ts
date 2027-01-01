import { describe, expect, it } from 'vitest';
import { describeIdempotencyContract } from '@angarika/testing';
import { MemoryIdempotencyStore } from './idempotency.js';

describeIdempotencyContract('MemoryIdempotencyStore', {
  create: () => new MemoryIdempotencyStore(),
});

describe('MemoryIdempotencyStore', () => {
  it('стартует запись, сохраняет ответ и отдаёт replay для того же hash', async () => {
    const store = new MemoryIdempotencyStore();
    const first = await store.begin({
      scope: 'command',
      key: 'k1',
      requestHash: 'hash',
      now: 1_000,
      expiresAt: 10_000,
    });
    expect(first).toEqual({ kind: 'started' });

    await store.complete({ scope: 'command', key: 'k1', response: { ok: true } });
    expect(
      await store.begin({
        scope: 'command',
        key: 'k1',
        requestHash: 'hash',
        now: 2_000,
        expiresAt: 10_000,
      }),
    ).toEqual({ kind: 'replay', response: { ok: true } });
  });

  it('другой requestHash — конфликт, не завершённая запись — in_progress', async () => {
    const store = new MemoryIdempotencyStore();
    await store.begin({ scope: 's', key: 'k', requestHash: 'a', now: 1_000, expiresAt: 10_000 });

    expect(
      await store.begin({ scope: 's', key: 'k', requestHash: 'b', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'conflict' });
    expect(
      await store.begin({ scope: 's', key: 'k', requestHash: 'a', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'in_progress' });
  });

  it('failed разрешает повторный старт, completed — нет', async () => {
    const store = new MemoryIdempotencyStore();
    await store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 1_000, expiresAt: 10_000 });
    await store.fail('s', 'k');
    expect(
      await store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 2_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'started' });

    await store.complete({ scope: 's', key: 'k', response: null });
    expect(
      await store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 3_000, expiresAt: 10_000 }),
    ).toEqual({ kind: 'replay', response: null });
  });

  it('истёкшая запись удаляется и не блокирует', async () => {
    const store = new MemoryIdempotencyStore();
    await store.begin({ scope: 's', key: 'k', requestHash: 'h', now: 1_000, expiresAt: 2_000 });

    expect(
      await store.begin({
        scope: 's',
        key: 'k',
        requestHash: 'other',
        now: 2_000,
        expiresAt: 5_000,
      }),
    ).toEqual({ kind: 'started' });
  });

  it('prune удаляет только истёкшие записи', async () => {
    const store = new MemoryIdempotencyStore();
    await store.begin({ scope: 's', key: 'old', requestHash: 'h', now: 1_000, expiresAt: 2_000 });
    await store.begin({ scope: 's', key: 'new', requestHash: 'h', now: 1_000, expiresAt: 9_000 });

    expect(await store.prune(3_000)).toBe(1);
    expect(await store.get('s', 'old')).toBeUndefined();
    expect(await store.get('s', 'new')).toBeDefined();
  });
});
