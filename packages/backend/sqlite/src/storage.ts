import { DatabaseSync } from 'node:sqlite';
import type { StoragePort, StorageSetOptions } from '@angarika/db';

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

/**
 * Кэш подготовленных выражений: `prepare()` разбирает SQL заново, и на
 * горячем пути (hub пишет историю на каждый broadcast) это доминирующая
 * стоимость. Statement создаётся один раз в конструкторе.
 */
type Prepared = ReturnType<DatabaseSync['prepare']>;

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

  readonly #stmtGet: Prepared;
  readonly #stmtSet: Prepared;
  readonly #stmtDelete: Prepared;
  readonly #stmtHas: Prepared;
  readonly #stmtKeys: Prepared;
  readonly #stmtKeysPrefix: Prepared;
  readonly #stmtKeysPrefixOpen: Prepared;
  readonly #stmtClear: Prepared;
  readonly #stmtClearPrefix: Prepared;
  readonly #stmtClearPrefixOpen: Prepared;
  readonly #stmtSweep: Prepared;
  readonly #stmtCount: Prepared;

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

    // Один prepare на запрос — дальше только bind + run/get.
    this.#stmtGet = this.#db.prepare('SELECT value, expires_at FROM kv WHERE key = ?');
    this.#stmtSet = this.#db.prepare(
      `INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
    );
    this.#stmtDelete = this.#db.prepare('DELETE FROM kv WHERE key = ?');
    this.#stmtHas = this.#db.prepare('SELECT expires_at FROM kv WHERE key = ?');
    this.#stmtKeys = this.#db.prepare(
      'SELECT key FROM kv WHERE expires_at IS NULL OR expires_at > ? ORDER BY key',
    );
    this.#stmtKeysPrefix = this.#db.prepare(
      `SELECT key FROM kv
       WHERE key >= ? AND key < ? AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY key`,
    );
    this.#stmtKeysPrefixOpen = this.#db.prepare(
      `SELECT key FROM kv
       WHERE key >= ? AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY key`,
    );
    this.#stmtClear = this.#db.prepare('DELETE FROM kv');
    this.#stmtClearPrefix = this.#db.prepare('DELETE FROM kv WHERE key >= ? AND key < ?');
    this.#stmtClearPrefixOpen = this.#db.prepare('DELETE FROM kv WHERE key >= ?');
    this.#stmtSweep = this.#db.prepare(
      'DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?',
    );
    this.#stmtCount = this.#db.prepare('SELECT COUNT(*) AS count FROM kv');
  }

  get<T = unknown>(key: string): Promise<T | undefined> {
    const row = this.#stmtGet.get(key) as Row | undefined;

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

    this.#stmtSet.run(key, serialized, expiresAt);

    this.#sets += 1;
    if (this.#sets >= this.#sweepEvery) {
      this.#sets = 0;
      this.sweep();
    }

    return Promise.resolve();
  }

  delete(key: string): Promise<boolean> {
    const result = this.#stmtDelete.run(key);
    return Promise.resolve(result.changes > 0);
  }

  has(key: string): Promise<boolean> {
    const row = this.#stmtHas.get(key) as { expires_at: number | null } | undefined;

    if (row === undefined) return Promise.resolve(false);

    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      this.#deleteKey(key);
      return Promise.resolve(false);
    }

    return Promise.resolve(true);
  }

  keys(prefix = ''): Promise<readonly string[]> {
    const upper = prefix === '' ? '' : prefixUpperBound(prefix);
    const rows =
      prefix === ''
        ? this.#stmtKeys.all(Date.now())
        : upper === ''
          ? this.#stmtKeysPrefixOpen.all(prefix, Date.now())
          : this.#stmtKeysPrefix.all(prefix, upper, Date.now());

    return Promise.resolve(rows.map((row) => (row as { key: string }).key));
  }

  clear(prefix = ''): Promise<void> {
    if (prefix === '') {
      this.#stmtClear.run();
      return Promise.resolve();
    }

    const upper = prefixUpperBound(prefix);
    if (upper === '') {
      this.#stmtClearPrefixOpen.run(prefix);
    } else {
      this.#stmtClearPrefix.run(prefix, upper);
    }

    return Promise.resolve();
  }

  /** Удалить просроченные ключи; возвращает число удалённых. */
  sweep(): number {
    const result = this.#stmtSweep.run(Date.now());

    return Number(result.changes);
  }

  get size(): number {
    const row = this.#stmtCount.get() as { count: number };
    return row.count;
  }

  close(): void {
    this.#db.close();
  }

  #deleteKey(key: string): void {
    this.#stmtDelete.run(key);
  }
}

/**
 * Наименьшая строка, которая больше любого продолжения `prefix`.
 *
 * `prefix + '\uffff'` не работает: U+FFFF не максимум (эмодзи, CJK Ext-B),
 * а продолжение с самим U+FFFF вообще выпадает из диапазона. Инкремент
 * последней code point даёт точную границу; для префикса из U+10FFFF —
 * открытый диапазон `key >= prefix`.
 */
function prefixUpperBound(prefix: string): string {
  const points = Array.from(prefix);

  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index];
    if (point === undefined) continue;

    const codePoint = point.codePointAt(0);
    if (codePoint === undefined || codePoint === 0x10ffff) continue;

    points[index] = String.fromCodePoint(codePoint + 1);
    return points.slice(0, index + 1).join('');
  }

  return '';
}

export function createStorage(options: SqliteStorageOptions = {}): SqliteStorage {
  return new SqliteStorage(options);
}
