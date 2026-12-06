import { DatabaseSync } from 'node:sqlite';
import type { StoragePort, StorageSetOptions } from '@angarika/backend-core';

export interface SqliteStorageOptions {
  /** Файл БД; по умолчанию `:memory:`. Для файла включаем WAL. */
  path?: string;
  /** Как часто (в set) делать sweep просроченных ключей. */
  sweepEvery?: number;
  /** busy_timeout для двух процессов на одном файле. */
  busyTimeoutMs?: number;
}

const DEFAULT_SWEEP_EVERY = 100;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

interface Row {
  value: string;
  expires_at: number | null;
}

/**
 * SQLite адаптер StoragePort на встроенном `node:sqlite`.
 *
 * Значения проходят JSON round-trip: объекты/массивы/примитивы — да;
 * Date станет строкой, Map/Set/классы потеряют прототип. Это записано в доках
 * и является контрактом адаптера, а не недоделкой.
 */
export class SqliteStorage implements StoragePort {
  readonly #db: DatabaseSync;
  readonly #sweepEvery: number;
  #sets = 0;

  constructor(options: SqliteStorageOptions = {}) {
    const sweepEvery = options.sweepEvery ?? DEFAULT_SWEEP_EVERY;
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;

    if (!Number.isInteger(sweepEvery) || sweepEvery <= 0) {
      throw new RangeError('SqliteStorage: sweepEvery должен быть положительным целым');
    }

    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
      throw new RangeError('SqliteStorage: busyTimeoutMs должен быть неотрицательным целым');
    }

    this.#sweepEvery = sweepEvery;
    this.#db = new DatabaseSync(options.path ?? ':memory:');
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}`);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS kv_expires ON kv(expires_at);
    `);
  }

  get<T = unknown>(key: string): Promise<T | undefined> {
    const row = this.#db.prepare('SELECT value, expires_at FROM kv WHERE key = ?').get(key) as
      Row | undefined;

    if (row === undefined) return Promise.resolve(undefined);

    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      this.#deleteKey(key);
      return Promise.resolve(undefined);
    }

    return Promise.resolve(JSON.parse(row.value) as T);
  }

  set(key: string, value: unknown, options: StorageSetOptions = {}): Promise<void> {
    const ttlMs = options.ttlMs;

    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new RangeError('Storage: ttlMs должен быть положительным числом');
    }

    // JSON.stringify типизирован как string, но для undefined/function
    // возвращает undefined; проверяем честно.
    const serialized = JSON.stringify(value) as string | undefined;

    if (serialized === undefined) {
      throw new TypeError('SqliteStorage: значение должно быть JSON-совместимым');
    }

    const expiresAt = ttlMs === undefined ? null : Date.now() + ttlMs;

    this.#db
      .prepare(
        `INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      )
      .run(key, serialized, expiresAt);

    this.#sets += 1;
    if (this.#sets >= this.#sweepEvery) {
      this.#sets = 0;
      this.sweep();
    }

    return Promise.resolve();
  }

  delete(key: string): Promise<boolean> {
    const result = this.#db.prepare('DELETE FROM kv WHERE key = ?').run(key);
    return Promise.resolve(result.changes > 0);
  }

  has(key: string): Promise<boolean> {
    const row = this.#db.prepare('SELECT expires_at FROM kv WHERE key = ?').get(key) as
      { expires_at: number | null } | undefined;

    if (row === undefined) return Promise.resolve(false);

    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      this.#deleteKey(key);
      return Promise.resolve(false);
    }

    return Promise.resolve(true);
  }

  keys(prefix = ''): Promise<readonly string[]> {
    const rows =
      prefix === ''
        ? this.#db
            .prepare('SELECT key FROM kv WHERE expires_at IS NULL OR expires_at > ? ORDER BY key')
            .all(Date.now())
        : this.#db
            .prepare(
              `SELECT key FROM kv
               WHERE key >= ? AND key < ? AND (expires_at IS NULL OR expires_at > ?)
               ORDER BY key`,
            )
            .all(prefix, `${prefix}\uffff`, Date.now());

    return Promise.resolve(rows.map((row) => (row as { key: string }).key));
  }

  clear(prefix = ''): Promise<void> {
    if (prefix === '') {
      this.#db.exec('DELETE FROM kv');
      return Promise.resolve();
    }

    this.#db.prepare('DELETE FROM kv WHERE key >= ? AND key < ?').run(prefix, `${prefix}\uffff`);

    return Promise.resolve();
  }

  /** Удалить просроченные ключи; возвращает число удалённых. */
  sweep(): number {
    const result = this.#db
      .prepare('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(Date.now());

    return Number(result.changes);
  }

  get size(): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS count FROM kv').get() as { count: number };
    return row.count;
  }

  close(): void {
    this.#db.close();
  }

  #deleteKey(key: string): void {
    this.#db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }
}

export function createSqliteStorage(options: SqliteStorageOptions = {}): SqliteStorage {
  return new SqliteStorage(options);
}
