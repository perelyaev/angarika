import { DatabaseSync } from 'node:sqlite';
import type {
  SettingsStore,
  SettingsStoreRecord,
  SettingsStoreUpdate,
  SettingsStoreWriteResult,
} from './types.js';
import { isPlainRecord } from './validation.js';

export interface SqliteSettingsStoreOptions {
  /** Файл БД; по умолчанию `:memory:`. Для файла включается WAL. */
  readonly path?: string;
  readonly busyTimeoutMs?: number;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const TABLE = '_angarika_settings';

type Prepared = ReturnType<DatabaseSync['prepare']>;

interface SettingsRow {
  readonly values_json: string;
  readonly version: number;
  readonly updated_at: string;
}

/**
 * SQLite-адаптер настроек: одна строка на namespace и CAS-версия.
 *
 * `BEGIN IMMEDIATE` сериализует писателей между процессами: две вкладки
 * администратора не могут молча перетереть изменения друг друга.
 */
export class SqliteSettingsStore implements SettingsStore {
  readonly #db: DatabaseSync;
  readonly #select: Prepared;
  readonly #upsert: Prepared;

  constructor(options: SqliteSettingsStoreOptions = {}) {
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
      throw new RangeError('SqliteSettingsStore: busyTimeoutMs должен быть неотрицательным целым');
    }
    this.#db = new DatabaseSync(options.path ?? ':memory:');
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}`);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${TABLE} (
        namespace TEXT PRIMARY KEY,
        values_json TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 0),
        updated_at TEXT NOT NULL
      );
    `);
    this.#select = this.#db.prepare(
      `SELECT values_json, version, updated_at FROM ${TABLE} WHERE namespace = ?`,
    );
    this.#upsert = this.#db.prepare(
      `INSERT INTO ${TABLE} (namespace, values_json, version, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace) DO UPDATE SET
         values_json = excluded.values_json,
         version = excluded.version,
         updated_at = excluded.updated_at`,
    );
  }

  read(namespace: string): Promise<SettingsStoreRecord> {
    const row = this.#select.get(namespace) as SettingsRow | undefined;
    if (row === undefined) {
      return Promise.resolve({ values: {}, version: 0, updatedAt: null });
    }
    const values: unknown = JSON.parse(row.values_json);
    if (!isPlainRecord(values)) {
      throw new Error(`SqliteSettingsStore: повреждены данные namespace ${namespace}`);
    }
    if (!Number.isInteger(row.version) || row.version < 0) {
      throw new Error(`SqliteSettingsStore: повреждена версия namespace ${namespace}`);
    }
    return Promise.resolve({
      values,
      version: row.version,
      updatedAt: row.updated_at,
    });
  }

  compareAndSet(namespace: string, update: SettingsStoreUpdate): Promise<SettingsStoreWriteResult> {
    if (!isPlainRecord(update.values)) {
      throw new TypeError('SqliteSettingsStore: values должен быть объектом');
    }
    const serialized = JSON.stringify(update.values) as string | undefined;
    if (serialized === undefined) {
      throw new TypeError('SqliteSettingsStore: значения должны быть JSON-совместимыми');
    }

    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.#select.get(namespace) as Pick<SettingsRow, 'version'> | undefined;
      const currentVersion = row?.version ?? 0;
      if (currentVersion !== update.expectedVersion) {
        this.#db.exec('ROLLBACK');
        return Promise.resolve({ ok: false, currentVersion });
      }
      const nextVersion = currentVersion + 1;
      this.#upsert.run(namespace, serialized, nextVersion, update.updatedAt);
      this.#db.exec('COMMIT');
      return Promise.resolve({ ok: true, version: nextVersion });
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }
}

export function createSqliteSettingsStore(
  options: SqliteSettingsStoreOptions = {},
): SqliteSettingsStore {
  return new SqliteSettingsStore(options);
}
