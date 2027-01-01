import { describe, expect, it } from 'vitest';

interface MediaLike {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
}

interface MediaStoreLike {
  list(query?: { readonly limit?: number }): Promise<readonly MediaLike[]>;
  get(id: string): Promise<MediaLike | undefined>;
  insert(record: {
    readonly id: string;
    readonly name: string;
    readonly contentType: string;
    readonly size: number;
    readonly url: string;
    readonly createdAt: number;
    readonly createdBy: string;
  }): Promise<void>;
  delete(id: string): Promise<boolean>;
}

export interface MediaContractOptions {
  create(): Promise<MediaStoreLike> | MediaStoreLike;
  cleanup?(): Promise<void> | void;
}

export function describeMediaContract(name: string, options: MediaContractOptions): void {
  describe(`${name}: media contract`, () => {
    it('insert/get/list/delete', async () => {
      const store = await options.create();
      try {
        await store.insert(media('m1', 'a.png', 1_000));
        await store.insert(media('m2', 'b.png', 2_000));

        expect((await store.list()).map((item) => item.id)).toEqual(['m2', 'm1']);
        expect((await store.get('m1'))?.name).toBe('a.png');
        expect(await store.delete('m1')).toBe(true);
        expect(await store.delete('m1')).toBe(false);
        expect((await store.list()).map((item) => item.id)).toEqual(['m2']);
      } finally {
        await options.cleanup?.();
      }
    });

    it('limit и уникальность id', async () => {
      const store = await options.create();
      try {
        await store.insert(media('m1', 'a.png', 1_000));
        expect(await store.list({ limit: 1 })).toHaveLength(1);
        await expect(store.insert(media('m1', 'dup.png', 3_000))).rejects.toThrow();
      } finally {
        await options.cleanup?.();
      }
    });
  });
}

function media(id: string, name: string, createdAt: number) {
  return {
    id,
    name,
    contentType: 'image/png',
    size: 10,
    url: `/media/${id}`,
    createdAt,
    createdBy: 'owner',
  };
}
