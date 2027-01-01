import { describe, expect, it } from 'vitest';

interface CredentialLike {
  readonly userId: string;
  readonly passwordHash: string;
  readonly totpSecret: string | null;
  readonly totpEnabledAt: number | null;
}

interface CredentialStoreLike {
  get(userId: string): Promise<CredentialLike | undefined>;
  updatePasswordHash(userId: string, passwordHash: string): Promise<void>;
  setTotp(
    userId: string,
    update: { readonly secret: string | null; readonly enabledAt: number | null },
  ): Promise<void>;
}

export interface CredentialContractOptions {
  create(): Promise<CredentialStoreLike> | CredentialStoreLike;
  /** Создать пользователя/креды, если адаптер не умеет insert. */
  seed?(store: CredentialStoreLike): Promise<void>;
  cleanup?(): Promise<void> | void;
}

export function describeCredentialContract(name: string, options: CredentialContractOptions): void {
  describe(`${name}: credential contract`, () => {
    it('get/updatePasswordHash/setTotp', async () => {
      const store = await options.create();
      try {
        if (options.seed !== undefined) await options.seed(store);
        const before = await store.get('u1');
        expect(before?.passwordHash).toBe('hash');

        await store.updatePasswordHash('u1', 'next-hash');
        await store.setTotp('u1', { secret: 'secret', enabledAt: 5_000 });
        expect(await store.get('u1')).toMatchObject({
          passwordHash: 'next-hash',
          totpSecret: 'secret',
          totpEnabledAt: 5_000,
        });

        await store.setTotp('u1', { secret: null, enabledAt: null });
        expect(await store.get('u1')).toMatchObject({ totpSecret: null, totpEnabledAt: null });
      } finally {
        await options.cleanup?.();
      }
    });

    it('неизвестный пользователь не обновляется', async () => {
      const store = await options.create();
      try {
        await expect(store.updatePasswordHash('nope', 'x')).rejects.toThrow();
      } finally {
        await options.cleanup?.();
      }
    });
  });
}
