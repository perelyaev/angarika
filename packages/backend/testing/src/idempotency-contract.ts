import { describe, expect, it } from 'vitest';

interface IdempotencyBeginLike {
  readonly kind: 'started' | 'replay' | 'conflict' | 'in_progress';
  readonly response?: unknown;
}

interface IdempotencyStoreLike {
  begin(input: {
    readonly scope: string;
    readonly key: string;
    readonly requestHash: string;
    readonly now?: number;
    readonly expiresAt: number;
  }): Promise<IdempotencyBeginLike>;
  complete(input: {
    readonly scope: string;
    readonly key: string;
    readonly response: unknown;
  }): Promise<void>;
  fail(scope: string, key: string): Promise<void>;
  get(scope: string, key: string): Promise<unknown>;
  prune(now?: number): Promise<number>;
}

export interface IdempotencyContractOptions {
  create(): Promise<IdempotencyStoreLike> | IdempotencyStoreLike;
  cleanup?(): Promise<void> | void;
}

/** Общий контракт идемпотентности для memory/SQLite/PostgreSQL-адаптеров. */
export function describeIdempotencyContract(
  name: string,
  options: IdempotencyContractOptions,
): void {
  describe(`${name}: idempotency contract`, () => {
    it('started → completed → replay', async () => {
      const store = await options.create();
      try {
        expect(
          await store.begin({
            scope: 'contract',
            key: 'a',
            requestHash: 'h',
            now: 1_000,
            expiresAt: 10_000,
          }),
        ).toEqual({ kind: 'started' });
        await store.complete({ scope: 'contract', key: 'a', response: { ok: true } });
        expect(
          await store.begin({
            scope: 'contract',
            key: 'a',
            requestHash: 'h',
            now: 2_000,
            expiresAt: 10_000,
          }),
        ).toEqual({ kind: 'replay', response: { ok: true } });
      } finally {
        await options.cleanup?.();
      }
    });

    it('conflict / in_progress / failed', async () => {
      const store = await options.create();
      try {
        await store.begin({
          scope: 'contract',
          key: 'b',
          requestHash: 'a',
          now: 1_000,
          expiresAt: 10_000,
        });
        expect(
          await store.begin({
            scope: 'contract',
            key: 'b',
            requestHash: 'other',
            now: 2_000,
            expiresAt: 10_000,
          }),
        ).toEqual({ kind: 'conflict' });
        expect(
          await store.begin({
            scope: 'contract',
            key: 'b',
            requestHash: 'a',
            now: 2_000,
            expiresAt: 10_000,
          }),
        ).toEqual({ kind: 'in_progress' });

        await store.fail('contract', 'b');
        expect(
          await store.begin({
            scope: 'contract',
            key: 'b',
            requestHash: 'a',
            now: 3_000,
            expiresAt: 10_000,
          }),
        ).toEqual({ kind: 'started' });
        await store.complete({ scope: 'contract', key: 'b', response: null });
      } finally {
        await options.cleanup?.();
      }
    });

    it('истёкшая запись не блокирует, prune считает', async () => {
      const store = await options.create();
      try {
        await store.begin({
          scope: 'contract',
          key: 'old',
          requestHash: 'h',
          now: 1_000,
          expiresAt: 2_000,
        });
        expect(
          await store.begin({
            scope: 'contract',
            key: 'old',
            requestHash: 'other',
            now: 3_000,
            expiresAt: 9_000,
          }),
        ).toEqual({ kind: 'started' });
        expect(await store.prune(10_000)).toBe(1);
        expect(await store.get('contract', 'old')).toBeUndefined();
      } finally {
        await options.cleanup?.();
      }
    });
  });
}
