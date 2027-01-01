import { describe, expect, it } from 'vitest';

interface OutboxMessageLike {
  readonly id: string;
  readonly topic: string;
  readonly attempts: number;
  readonly lastError: string | null;
}

interface OutboxStoreLike {
  enqueue(
    input: {
      readonly topic: string;
      readonly payload: unknown;
      readonly availableAt?: number;
      readonly maxAttempts?: number;
    },
    now?: number,
  ): Promise<OutboxMessageLike>;
  claim(limit: number, now?: number): Promise<readonly OutboxMessageLike[]>;
  complete(id: string): Promise<void>;
  fail(id: string, error: string, retryAt: number): Promise<void>;
  listDead(limit: number): Promise<readonly OutboxMessageLike[]>;
  stats(now?: number): Promise<{
    readonly pending: number;
    readonly ready: number;
    readonly dead: number;
  }>;
}

export interface OutboxContractOptions {
  create(): Promise<OutboxStoreLike> | OutboxStoreLike;
  cleanup?(): Promise<void> | void;
}

/** Общий контракт outbox для memory/SQLite/PostgreSQL-адаптеров. */
export function describeOutboxContract(name: string, options: OutboxContractOptions): void {
  describe(`${name}: outbox contract`, () => {
    it('очередь отдаёт сообщение ровно одному claim', async () => {
      const store = await options.create();
      try {
        const message = await store.enqueue({ topic: 'contract', payload: { n: 1 } }, 1_000);
        const claimed = await store.claim(10, 1_000);
        expect(claimed.map((item) => item.id)).toEqual([message.id]);
        expect(await store.claim(10, 1_000)).toEqual([]);
        expect(await store.stats(1_000)).toEqual({ pending: 1, ready: 0, dead: 0 });
        await store.complete(message.id);
      } finally {
        await options.cleanup?.();
      }
    });

    it('retry и dead-letter', async () => {
      const store = await options.create();
      try {
        const message = await store.enqueue(
          { topic: 'contract', payload: null, maxAttempts: 2 },
          2_000,
        );
        await store.claim(1, 2_000);
        await store.fail(message.id, 'first', 2_000);
        await store.claim(1, 2_000);
        await store.fail(message.id, 'second', 2_000);

        expect(await store.claim(1, 2_000)).toEqual([]);
        expect((await store.listDead(10)).map((item) => item.id)).toEqual([message.id]);
        expect(await store.stats(2_000)).toEqual({ pending: 0, ready: 0, dead: 1 });
        await store.complete(message.id);
      } finally {
        await options.cleanup?.();
      }
    });

    it('availableAt скрывает сообщение до срока', async () => {
      const store = await options.create();
      try {
        const message = await store.enqueue(
          { topic: 'contract', payload: null, availableAt: 5_000 },
          3_000,
        );
        expect(await store.claim(1, 3_000)).toEqual([]);
        expect(await store.stats(3_000)).toEqual({ pending: 1, ready: 0, dead: 0 });
        expect(await store.claim(1, 5_000)).toHaveLength(1);
        await store.complete(message.id);
      } finally {
        await options.cleanup?.();
      }
    });
  });
}
