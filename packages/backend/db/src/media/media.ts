/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
export interface MediaRecord {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly url: string;
  readonly createdAt: number;
  readonly createdBy: string;
}

export interface MediaQuery {
  readonly limit?: number;
}

/** Порт метаданных медиатеки; сами файлы хранит приложение. */
export interface MediaStorePort {
  list(query?: MediaQuery): Promise<readonly MediaRecord[]>;
  get(id: string): Promise<MediaRecord | undefined>;
  insert(record: MediaRecord): Promise<void>;
  delete(id: string): Promise<boolean>;
}

export class MemoryMediaStore implements MediaStorePort {
  readonly #items = new Map<string, MediaRecord>();

  async list(query: MediaQuery = {}): Promise<readonly MediaRecord[]> {
    const limit = clamp(query.limit);
    return [...this.#items.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, limit);
  }

  async get(id: string): Promise<MediaRecord | undefined> {
    return this.#items.get(id);
  }

  async insert(record: MediaRecord): Promise<void> {
    if (this.#items.has(record.id)) throw new Error(`media: ${record.id} уже существует`);
    this.#items.set(record.id, record);
  }

  async delete(id: string): Promise<boolean> {
    return this.#items.delete(id);
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) return 50;
  return Math.min(limit, 200);
}
