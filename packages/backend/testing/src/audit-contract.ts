import { describe, expect, it } from 'vitest';

interface AuditEventLike {
  readonly id: number;
  readonly at: number;
  readonly commandId: string;
  readonly result: 'ok' | 'error';
  readonly actorUsername?: string;
}

interface AuditStoreLike {
  append(input: {
    readonly at: number;
    readonly actorId: string;
    readonly actorUsername?: string;
    readonly commandId: string;
    readonly requestId: string;
    readonly result: 'ok' | 'error';
    readonly errorCode?: string;
    readonly details?: unknown;
  }): Promise<AuditEventLike>;
  list(query?: {
    readonly limit?: number;
    readonly before?: number;
    readonly result?: 'ok' | 'error';
    readonly commandId?: string;
    readonly actorUsername?: string;
  }): Promise<{ readonly items: readonly AuditEventLike[]; readonly nextCursor?: number }>;
  export(query?: {
    readonly since?: number;
    readonly until?: number;
    readonly commandId?: string;
    readonly result?: 'ok' | 'error';
    readonly limit?: number;
  }): Promise<readonly AuditEventLike[]>;
  prune(options?: { readonly olderThanDays?: number; readonly maxRows?: number }): Promise<number>;
}

export interface AuditContractOptions {
  create(): Promise<AuditStoreLike> | AuditStoreLike;
  cleanup?(): Promise<void> | void;
}

/** Общий контракт журнала аудита. */
export function describeAuditContract(name: string, options: AuditContractOptions): void {
  describe(`${name}: audit contract`, () => {
    it('list отдаёт новые первыми и cursor', async () => {
      const store = await options.create();
      try {
        const first = await store.append(event('a', 'ok'));
        const second = await store.append(event('b', 'ok'));
        const page = await store.list({ limit: 1 });
        expect(page.items.map((item) => item.id)).toEqual([second.id]);
        expect(page.nextCursor).toBe(second.id);

        const next = await store.list({
          limit: 10,
          ...(page.nextCursor === undefined ? {} : { before: page.nextCursor }),
        });
        expect(next.items.map((item) => item.id)).toEqual([first.id]);
      } finally {
        await options.cleanup?.();
      }
    });

    it('фильтры result/commandId/actorUsername', async () => {
      const store = await options.create();
      try {
        await store.append(event('a', 'ok', 'owner'));
        await store.append(event('b', 'error', 'editor'));
        expect((await store.list({ result: 'error' })).items.map((i) => i.id)).toHaveLength(1);
        expect((await store.list({ commandId: 'b' })).items.map((i) => i.id)).toHaveLength(1);
        expect((await store.list({ actorUsername: 'owner' })).items.map((i) => i.id)).toHaveLength(
          1,
        );
      } finally {
        await options.cleanup?.();
      }
    });

    it('export идёт старыми первыми и применяет окно', async () => {
      const store = await options.create();
      try {
        await store.append({ ...event('a', 'ok'), at: 1_000 });
        await store.append({ ...event('b', 'ok'), at: 2_000 });
        await store.append({ ...event('a', 'ok'), at: 3_000 });

        expect((await store.export()).map((item) => item.at)).toEqual([1_000, 2_000, 3_000]);
        expect((await store.export({ since: 2_000 })).map((item) => item.at)).toEqual([
          2_000, 3_000,
        ]);
        expect(
          (await store.export({ until: 2_000, commandId: 'b' })).map((item) => item.at),
        ).toEqual([2_000]);
      } finally {
        await options.cleanup?.();
      }
    });

    it('prune maxRows оставляет последние записи', async () => {
      const store = await options.create();
      try {
        for (let index = 0; index < 5; index += 1) {
          await store.append({ ...event('a', 'ok'), at: 1_000 + index });
        }
        expect(await store.prune({ maxRows: 2 })).toBe(3);
        const rest = await store.list({ limit: 10 });
        expect(rest.items).toHaveLength(2);
        expect(rest.items[0]?.at).toBe(1_004);
      } finally {
        await options.cleanup?.();
      }
    });
  });
}

function event(
  commandId: string,
  result: 'ok' | 'error',
  actorUsername?: string,
): {
  at: number;
  actorId: string;
  actorUsername?: string;
  commandId: string;
  requestId: string;
  result: 'ok' | 'error';
} {
  return {
    at: 1_000,
    actorId: 'owner',
    ...(actorUsername === undefined ? {} : { actorUsername }),
    commandId,
    requestId: 'req',
    result,
  };
}
