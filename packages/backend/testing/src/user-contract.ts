import { describe, expect, it } from 'vitest';

interface UserLike {
  readonly id: string;
  readonly username: string;
  readonly role: 'owner' | 'editor' | 'viewer';
  readonly passwordHash: string;
  readonly totpSecret: string | null;
  readonly totpEnabledAt: number | null;
  readonly disabledAt: number | null;
}

interface UserStoreLike {
  list(): Promise<readonly UserLike[]>;
  get(id: string): Promise<UserLike | undefined>;
  getByUsername(username: string): Promise<UserLike | undefined>;
  insert(input: {
    readonly id: string;
    readonly username: string;
    readonly passwordHash: string;
    readonly role: 'owner' | 'editor' | 'viewer';
    readonly createdAt: number;
    readonly createdBy: string;
  }): Promise<void>;
  updateRole(id: string, role: 'owner' | 'editor' | 'viewer'): Promise<void>;
  updateDisabled(id: string, disabledAt: number | null): Promise<void>;
  updatePasswordHash(id: string, passwordHash: string): Promise<void>;
  setTotpSecret(id: string, secret: string | null): Promise<void>;
  setTotpEnabled(id: string, enabledAt: number | null): Promise<void>;
  count(): Promise<number>;
  ownerCount(): Promise<number>;
}

export interface UserContractOptions {
  create(): Promise<UserStoreLike> | UserStoreLike;
  cleanup?(): Promise<void> | void;
}

export function describeUserContract(name: string, options: UserContractOptions): void {
  describe(`${name}: user contract`, () => {
    it('insert/get/list и ownerCount', async () => {
      const store = await options.create();
      try {
        await store.insert(user('u1', 'alice', 'owner'));
        await store.insert(user('u2', 'bob', 'viewer'));

        expect((await store.list()).map((item) => item.id)).toEqual(['u1', 'u2']);
        expect((await store.get('u1'))?.username).toBe('alice');
        expect((await store.getByUsername('bob'))?.id).toBe('u2');
        expect(await store.count()).toBe(2);
        expect(await store.ownerCount()).toBe(1);
      } finally {
        await options.cleanup?.();
      }
    });

    it('обновляет роль, disabled и учётные данные', async () => {
      const store = await options.create();
      try {
        await store.insert(user('u1', 'alice', 'owner'));
        await store.updateRole('u1', 'editor');
        await store.updateDisabled('u1', 5_000);
        await store.updatePasswordHash('u1', 'new-hash');
        await store.setTotpSecret('u1', 'secret');
        await store.setTotpEnabled('u1', 6_000);

        const updated = await store.get('u1');
        expect(updated).toMatchObject({
          role: 'editor',
          disabledAt: 5_000,
          passwordHash: 'new-hash',
          totpSecret: 'secret',
          totpEnabledAt: 6_000,
        });
        expect(await store.ownerCount()).toBe(0);
      } finally {
        await options.cleanup?.();
      }
    });

    it('отклоняет дубли логина и id', async () => {
      const store = await options.create();
      try {
        await store.insert(user('u1', 'alice', 'viewer'));
        await expect(store.insert(user('u2', 'alice', 'viewer'))).rejects.toThrow();
        await expect(store.insert(user('u1', 'bob', 'viewer'))).rejects.toThrow();
      } finally {
        await options.cleanup?.();
      }
    });
  });
}

function user(id: string, username: string, role: 'owner' | 'editor' | 'viewer') {
  return {
    id,
    username,
    passwordHash: 'hash',
    role,
    createdAt: 1_000,
    createdBy: 'owner',
  };
}
