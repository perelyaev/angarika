/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
export type UserRole = 'owner' | 'editor' | 'viewer';

export interface UserRecord {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly totpSecret: string | null;
  readonly totpEnabledAt: number | null;
  readonly disabledAt: number | null;
  readonly createdAt: number;
  readonly createdBy: string;
}

export interface UserInsert {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role?: UserRole;
  readonly createdAt: number;
  readonly createdBy: string;
}

/** Порт пользователей Admin (учётные данные встроены: одна таблица). */
export interface UserStorePort {
  list(): Promise<readonly UserRecord[]>;
  get(id: string): Promise<UserRecord | undefined>;
  getByUsername(username: string): Promise<UserRecord | undefined>;
  insert(input: UserInsert): Promise<void>;
  updateRole(id: string, role: UserRole): Promise<void>;
  updateDisabled(id: string, disabledAt: number | null): Promise<void>;
  updatePasswordHash(id: string, passwordHash: string): Promise<void>;
  setTotpSecret(id: string, secret: string | null): Promise<void>;
  setTotpEnabled(id: string, enabledAt: number | null): Promise<void>;
  count(): Promise<number>;
  ownerCount(): Promise<number>;
}

export interface MemoryUserStoreOptions {
  /** Позволяет имитировать занятость логина и роль по умолчанию. */
  readonly role?: UserRole;
}

/** In-memory пользователи для тестов. */
export class MemoryUserStore implements UserStorePort {
  readonly #users = new Map<string, UserRecord>();
  readonly #role: UserRole;

  constructor(options: MemoryUserStoreOptions = {}) {
    this.#role = options.role ?? 'viewer';
  }

  async list(): Promise<readonly UserRecord[]> {
    return [...this.#users.values()].sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.username.localeCompare(right.username),
    );
  }

  async get(id: string): Promise<UserRecord | undefined> {
    return this.#users.get(id);
  }

  async getByUsername(username: string): Promise<UserRecord | undefined> {
    for (const user of this.#users.values()) {
      if (user.username === username) return user;
    }
    return undefined;
  }

  async insert(input: UserInsert): Promise<void> {
    if (await this.getByUsername(input.username)) {
      throw new Error(`user: логин ${input.username} уже занят`);
    }
    if (this.#users.has(input.id)) throw new Error(`user: id ${input.id} уже занят`);
    this.#users.set(input.id, {
      ...input,
      role: input.role ?? this.#role,
      totpSecret: null,
      totpEnabledAt: null,
      disabledAt: null,
    });
  }

  async updateRole(id: string, role: UserRole): Promise<void> {
    await this.#patch(id, { role });
  }

  async updateDisabled(id: string, disabledAt: number | null): Promise<void> {
    await this.#patch(id, { disabledAt });
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.#patch(id, { passwordHash });
  }

  async setTotpSecret(id: string, secret: string | null): Promise<void> {
    await this.#patch(id, { totpSecret: secret });
  }

  async setTotpEnabled(id: string, enabledAt: number | null): Promise<void> {
    await this.#patch(id, { totpEnabledAt: enabledAt });
  }

  async count(): Promise<number> {
    return this.#users.size;
  }

  async ownerCount(): Promise<number> {
    let count = 0;
    for (const user of this.#users.values()) {
      if (user.role === 'owner' && user.disabledAt === null) count += 1;
    }
    return count;
  }

  async #patch(id: string, patch: Partial<UserRecord>): Promise<void> {
    const current = this.#users.get(id);
    if (current === undefined) throw new Error(`user: ${id} не найден`);
    this.#users.set(id, { ...current, ...patch });
  }
}
