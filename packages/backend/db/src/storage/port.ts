/**
 * Контракт key-value хранилища с TTL.
 *
 * Значения — JSON-совместимые; сериализацию выполняет адаптер.
 * `get<T>` — договорённость вызывающего: хранилище не проверяет тип.
 */
export interface StoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: StorageSetOptions): Promise<void>;
  delete(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  /** Ключи с префиксом, лексикографически — для детерминированных ответов. */
  keys(prefix?: string): Promise<readonly string[]>;
  clear(prefix?: string): Promise<void>;
}

export interface StorageSetOptions {
  /** Время жизни в миллисекундах; не задано — без TTL. */
  ttlMs?: number;
}
