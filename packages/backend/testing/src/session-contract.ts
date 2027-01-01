import { describe, expect, it } from 'vitest';

interface SessionRecordLike {
  readonly tokenHash: string;
  readonly id: string;
  readonly actorId: string;
  readonly csrfToken: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

interface SessionSummaryLike {
  readonly id: string;
  readonly current?: boolean;
}

interface SessionStoreLike {
  create(record: SessionRecordLike): Promise<void>;
  find(
    tokenHash: string,
    now?: number,
  ): Promise<{ readonly kind: 'valid' | 'expired' | 'missing' }>;
  delete(tokenHash: string): Promise<void>;
  deleteExpired(now?: number): Promise<number>;
  list(
    actorId?: string,
    currentSessionId?: string,
    now?: number,
  ): Promise<readonly SessionSummaryLike[]>;
  revokeOne(sessionId: string, actorId?: string): Promise<number>;
  revokeAll(actorId: string): Promise<number>;
  revokeOthers(actorId: string, keepSessionId?: string): Promise<number>;
}

export interface SessionContractOptions {
  create(): Promise<SessionStoreLike> | SessionStoreLike;
  cleanup?(): Promise<void> | void;
}

/** Общий контракт серверных сессий. */
export function describeSessionContract(name: string, options: SessionContractOptions): void {
  describe(`${name}: session contract`, () => {
    it('создаёт сессию и находит её, истёкшая удаляется', async () => {
      const store = await options.create();
      try {
        await store.create(record('h1', 's1', 1_000, 2_000));
        expect(await store.find('h1', 1_500)).toEqual({
          kind: 'valid',
          record: record('h1', 's1', 1_000, 2_000),
        });
        expect(await store.find('h1', 2_000)).toEqual({ kind: 'expired' });
        expect(await store.find('h1', 2_500)).toEqual({ kind: 'missing' });
      } finally {
        await options.cleanup?.();
      }
    });

    it('list скрывает истёкшие и отмечает текущую', async () => {
      const store = await options.create();
      try {
        await store.create(record('h1', 's1', 1_000, 10_000));
        await store.create(record('h2', 's2', 2_000, 10_000));
        await store.create(record('h3', 's3', 3_000, 2_500));

        const list = await store.list('owner', 's2', 2_600);
        expect(list.map((item) => item.id)).toEqual(['s2', 's1']);
        expect(list[0]?.current).toBe(true);
        expect(list[1]?.current).toBe(false);
      } finally {
        await options.cleanup?.();
      }
    });

    it('revokeOne учитывает actor, revokeOthers сохраняет текущую', async () => {
      const store = await options.create();
      try {
        await store.create(record('h1', 's1', 1_000, 10_000));
        await store.create(record('h2', 's2', 2_000, 10_000));
        await store.create(record('h3', 's3', 3_000, 10_000));

        expect(await store.revokeOne('s1', 'other')).toBe(0);
        expect(await store.revokeOne('s1', 'owner')).toBe(1);
        expect(await store.revokeOthers('owner', 's2')).toBe(1);
        expect((await store.list('owner', undefined, 1_500)).map((item) => item.id)).toEqual([
          's2',
        ]);
        expect(await store.revokeAll('owner')).toBe(1);
      } finally {
        await options.cleanup?.();
      }
    });

    it('deleteExpired удаляет только просроченные', async () => {
      const store = await options.create();
      try {
        await store.create(record('h1', 's1', 1_000, 2_000));
        await store.create(record('h2', 's2', 1_000, 9_000));
        expect(await store.deleteExpired(3_000)).toBe(1);
        expect(await store.find('h1', 3_000)).toEqual({ kind: 'missing' });
        expect((await store.find('h2', 3_000)).kind).toBe('valid');
      } finally {
        await options.cleanup?.();
      }
    });
  });
}

function record(tokenHash: string, id: string, createdAt: number, expiresAt: number) {
  return {
    tokenHash,
    id,
    actorId: 'owner',
    csrfToken: `csrf-${id}`,
    createdAt,
    expiresAt,
    ip: '127.0.0.1',
    userAgent: null,
  };
}
