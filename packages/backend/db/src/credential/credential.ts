/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
export interface CredentialRecord {
  readonly userId: string;
  readonly passwordHash: string;
  readonly totpSecret: string | null;
  readonly totpEnabledAt: number | null;
}

export interface CredentialUpdate {
  readonly secret: string | null;
  readonly enabledAt: number | null;
}

/** Порт пароля/TOTP-состояния; логин и роль живут в UserStorePort. */
export interface CredentialStorePort {
  get(userId: string): Promise<CredentialRecord | undefined>;
  updatePasswordHash(userId: string, passwordHash: string): Promise<void>;
  setTotp(userId: string, update: CredentialUpdate): Promise<void>;
}

export class MemoryCredentialStore implements CredentialStorePort {
  readonly #items = new Map<string, CredentialRecord>();

  async get(userId: string): Promise<CredentialRecord | undefined> {
    return this.#items.get(userId);
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    const current = this.#items.get(userId);
    if (current === undefined) throw new Error(`credential: ${userId} не найден`);
    this.#items.set(userId, { ...current, passwordHash });
  }

  async setTotp(userId: string, update: CredentialUpdate): Promise<void> {
    const current = this.#items.get(userId);
    if (current === undefined) throw new Error(`credential: ${userId} не найден`);
    this.#items.set(userId, {
      ...current,
      totpSecret: update.secret,
      totpEnabledAt: update.enabledAt,
    });
  }

  /** Тестовый помощник: создать запись без отдельного insert-порта. */
  async seed(record: CredentialRecord): Promise<void> {
    this.#items.set(record.userId, record);
  }
}
