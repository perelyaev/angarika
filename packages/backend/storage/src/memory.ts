import type { StoragePort, StorageSetOptions } from '@angarika/backend-core';

interface Entry {
  value: unknown;
  expiresAt: number | undefined;
}

export interface MemoryStorageOptions {
  /** Как часто (в set) делать sweep просроченных ключей. */
  sweepEvery?: number;
}

const DEFAULT_SWEEP_EVERY = 100;

/**
 * In-memory StoragePort: процесс, без персистентности.
 *
 * Подходит для тестов, локальной разработки и hub history в одном узле.
 * Между перезапусками данные не живут — это не кэш и не БД.
 */
export class MemoryStorage implements StoragePort {
  readonly #entries = new Map<string, Entry>();
  readonly #sweepEvery: number;
  #sets = 0;

  constructor(options: MemoryStorageOptions = {}) {
    const sweepEvery = options.sweepEvery ?? DEFAULT_SWEEP_EVERY;

    if (!Number.isInteger(sweepEvery) || sweepEvery <= 0) {
      throw new RangeError('Storage: sweepEvery должен быть положительным целым');
    }

    this.#sweepEvery = sweepEvery;
  }

  get<T = unknown>(key: string): Promise<T | undefined> {
    const entry = this.#live(key);
    return Promise.resolve(entry?.value as T | undefined);
  }

  set(key: string, value: unknown, options: StorageSetOptions = {}): Promise<void> {
    const ttlMs = options.ttlMs;

    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new RangeError('Storage: ttlMs должен быть положительным числом');
    }

    this.#entries.set(key, {
      value,
      expiresAt: ttlMs === undefined ? undefined : Date.now() + ttlMs,
    });

    // Без sweep протухшие ключи, к которым никто не обращался, жили бы вечно.
    this.#sets += 1;
    if (this.#sets >= this.#sweepEvery) {
      this.#sets = 0;
      this.sweep();
    }

    return Promise.resolve();
  }

  /** Публичный seam для тестов и ручной очистки; возвращает число удалённых. */
  sweep(): number {
    const before = this.#entries.size;
    this.#purge();
    return before - this.#entries.size;
  }

  get size(): number {
    return this.#entries.size;
  }

  delete(key: string): Promise<boolean> {
    this.#purge();
    return Promise.resolve(this.#entries.delete(key));
  }

  has(key: string): Promise<boolean> {
    return Promise.resolve(this.#live(key) !== undefined);
  }

  keys(prefix = ''): Promise<readonly string[]> {
    this.#purge();

    return Promise.resolve(
      [...this.#entries.keys()].filter((key) => key.startsWith(prefix)).sort(),
    );
  }

  clear(prefix = ''): Promise<void> {
    if (prefix === '') {
      this.#entries.clear();
      return Promise.resolve();
    }

    for (const key of this.#entries.keys()) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }

    return Promise.resolve();
  }

  /** Живая запись или undefined; просроченные удаляются по пути. */
  #live(key: string): Entry | undefined {
    const entry = this.#entries.get(key);

    if (entry === undefined) return undefined;

    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.#entries.delete(key);
      return undefined;
    }

    return entry;
  }

  #purge(): void {
    const now = Date.now();

    for (const [key, entry] of this.#entries) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
        this.#entries.delete(key);
      }
    }
  }
}

export function createMemoryStorage(options: MemoryStorageOptions = {}): StoragePort {
  return new MemoryStorage(options);
}
