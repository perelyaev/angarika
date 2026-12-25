import type { StoragePort, StorageSetOptions } from '@angarika/db';

/**
 * Минимальная структурная часть пула: `pg.Pool` и PGlite подходят без
 * адаптеров. Пакет не зависит от `pg`, поэтому его типы и установка не тянут
 * драйвер в приложения, которые передают свой пул.
 */
export interface PostgresQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  /** Выполнить несколько SQL-стейтментов; есть у PGlite, у pg-клиента — query. */
  exec?(sql: string): Promise<unknown>;
}

export interface PostgresStorageOptions {
  /** Имя таблицы; по умолчанию `angarika_kv`. */
  table?: string;
}

const DEFAULT_TABLE = 'angarika_kv';
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

/**
 * `StoragePort` поверх PostgreSQL.
 *
 * Значения хранятся как JSON-текст: тот же round-trip, что у SQLite-адаптера
 * (Date станет строкой, Map/Set потеряют прототип). TTL — `timestamptz`:
 * просроченные ключи не видны `get`/`has`/`keys`; физическая чистка — `sweep`.
 */
export class PostgresStorage implements StoragePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;

  constructor(pool: PostgresQueryable, options: PostgresStorageOptions = {}) {
    const table = options.table ?? DEFAULT_TABLE;

    if (!TABLE_NAME.test(table)) {
      throw new RangeError(
        'PostgresStorage: table должен быть lower_snake_case идентификатором до 63 символов',
      );
    }

    this.#pool = pool;
    this.#table = table;
  }

  get<T = unknown>(key: string): Promise<T | undefined> {
    return this.#pool
      .query(
        `SELECT value FROM ${this.#table}
         WHERE key = $1 AND (expires_at IS NULL OR expires_at > now())`,
        [key],
      )
      .then((result) => {
        const row = result.rows[0];
        if (row === undefined) return undefined;
        if (typeof row.value !== 'string') {
          throw new TypeError('PostgresStorage: ожидалась JSON-строка в value');
        }
        return JSON.parse(row.value) as T;
      });
  }

  set(key: string, value: unknown, options: StorageSetOptions = {}): Promise<void> {
    const ttlMs = options.ttlMs;

    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new RangeError('Storage: ttlMs должен быть положительным числом');
    }

    const serialized = JSON.stringify(value) as string | undefined;
    if (serialized === undefined) {
      throw new TypeError('PostgresStorage: значение должно быть JSON-совместимым');
    }

    return this.#pool
      .query(
        `INSERT INTO ${this.#table} (key, value, expires_at)
         VALUES ($1, $2, CASE
           WHEN $3::double precision IS NULL THEN NULL
           ELSE now() + ($3::double precision * interval '1 millisecond')
         END)
         ON CONFLICT (key) DO UPDATE
           SET value = excluded.value, expires_at = excluded.expires_at`,
        [key, serialized, ttlMs ?? null],
      )
      .then(() => undefined);
  }

  delete(key: string): Promise<boolean> {
    return this.#pool
      .query(`DELETE FROM ${this.#table} WHERE key = $1 RETURNING key`, [key])
      .then((result) => result.rows.length > 0);
  }

  has(key: string): Promise<boolean> {
    return this.#pool
      .query(
        `SELECT key FROM ${this.#table}
         WHERE key = $1 AND (expires_at IS NULL OR expires_at > now())`,
        [key],
      )
      .then((result) => result.rows.length > 0);
  }

  keys(prefix = ''): Promise<readonly string[]> {
    const filter = prefix === '' ? '' : 'AND left(key, char_length($1)) = $1';
    const values = prefix === '' ? [] : [prefix];
    return this.#pool
      .query(
        `SELECT key FROM ${this.#table}
         WHERE (expires_at IS NULL OR expires_at > now())
         ${filter}
         ORDER BY key COLLATE "C"`,
        values,
      )
      .then((result) => result.rows.map((row) => String(row.key)));
  }

  clear(prefix = ''): Promise<void> {
    const where = prefix === '' ? '' : 'WHERE left(key, char_length($1)) = $1';
    const values = prefix === '' ? [] : [prefix];
    return this.#pool.query(`DELETE FROM ${this.#table} ${where}`, values).then(() => undefined);
  }

  /** Удалить просроченные ключи; возвращает число удалённых. */
  sweep(): Promise<number> {
    return this.#pool
      .query(
        `DELETE FROM ${this.#table}
         WHERE expires_at IS NOT NULL AND expires_at <= now()
         RETURNING key`,
      )
      .then((result) => result.rows.length);
  }
}

/**
 * Создать хранилище и таблицу. DDL идемпотентен; индекс по `expires_at`
 * ускоряет sweep и проверку TTL на больших таблицах.
 */
export async function createPostgresStorage(
  pool: PostgresQueryable,
  options: PostgresStorageOptions = {},
): Promise<PostgresStorage> {
  const storage = new PostgresStorage(pool, options);
  const table = options.table ?? DEFAULT_TABLE;

  await pool.query(
    `CREATE TABLE IF NOT EXISTS ${table} (
       key TEXT PRIMARY KEY,
       value TEXT NOT NULL,
       expires_at TIMESTAMPTZ
     )`,
  );
  await pool.query(`CREATE INDEX IF NOT EXISTS ${table}_expires_idx ON ${table} (expires_at)`);

  return storage;
}
