import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { MigrationDriver, MigrationRecord, MigrationStore } from '@angarika/db';

/** Таблица применённых миграций: единственный источник правды о истории. */
export const MIGRATIONS_TABLE = '_angarika_migrations';

export interface SqliteMigrationStoreOptions {
  /** Файл БД; по умолчанию `:memory:`. Для файла включаем WAL. */
  path?: string;
  /**
   * Только чтение: `status` и `--dry-run` не должны создавать БД. Если файла
   * нет, `applied()` вернёт пустую историю, а `transaction()` откажет.
   */
  readOnly?: boolean;
  /** busy_timeout для двух процессов на одном файле. */
  busyTimeoutMs?: number;
}

const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

interface MigrationRow {
  readonly id: string;
  readonly checksum: string;
  readonly applied_at: string;
  readonly execution_ms: number;
}

/**
 * SQLite-драйвер порта `MigrationStore` на встроенном `node:sqlite`.
 *
 * Транзакция на миграцию: `BEGIN IMMEDIATE` → SQL → запись в
 * `_angarika_migrations` → `COMMIT`; любая ошибка откатывает всё, включая
 * DDL (SQLite транзакционен для схемы). Драйвер синхронный, как и
 * `SqliteStorage`; порт скрывает это за Promise.
 */
export class SqliteMigrationStore implements MigrationStore {
  #db: DatabaseSync | null;
  readonly #readOnly: boolean;
  #inTransaction = false;

  constructor(options: SqliteMigrationStoreOptions = {}) {
    const path = options.path ?? ':memory:';
    const readOnly = options.readOnly === true;
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;

    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
      throw new RangeError('SqliteMigrationStore: busyTimeoutMs должен быть неотрицательным целым');
    }

    this.#readOnly = readOnly;
    // Read-only не открывает несуществующий файл: status до первого migrate
    // должен показывать «всё pending», а не создавать пустую БД.
    const missing = readOnly && path !== ':memory:' && !existsSync(path);

    this.#db = missing ? null : new DatabaseSync(path, readOnly ? { readOnly: true } : {});

    if (this.#db !== null) {
      if (!readOnly) this.#db.exec('PRAGMA journal_mode = WAL');
      this.#db.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}`);
    }
  }

  /** Создаёт таблицу миграций. На read-only сторе — no-op. */
  setup(): Promise<void> {
    if (this.#db !== null && !this.#readOnly) this.#createTable(this.#db);

    return Promise.resolve();
  }

  applied(): Promise<readonly MigrationRecord[]> {
    const db = this.#db;
    if (db === null) return Promise.resolve([]);

    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(MIGRATIONS_TABLE);
    if (exists === undefined) return Promise.resolve([]);

    // rowid — порядок применения: строки только добавляются и удаляются с
    // хвоста, поэтому он совпадает с историей миграций.
    const rows = db
      .prepare(
        `SELECT id, checksum, applied_at, execution_ms
         FROM ${MIGRATIONS_TABLE}
         ORDER BY rowid`,
      )
      .all() as unknown as readonly MigrationRow[];

    return Promise.resolve(
      rows.map((row) => ({
        id: row.id,
        checksum: row.checksum,
        appliedAt: row.applied_at,
        executionMs: row.execution_ms,
      })),
    );
  }

  async transaction<T>(work: (driver: MigrationDriver) => Promise<T>): Promise<T> {
    const db = this.#db;

    if (db === null || this.#readOnly) {
      throw new Error(
        'SqliteMigrationStore: стор открыт только для чтения — применение миграций недоступно',
      );
    }

    if (this.#inTransaction) {
      throw new Error('SqliteMigrationStore: вложенные транзакции миграций не поддерживаются');
    }

    // rollback() не вызывает setup(): таблица нужна и ему, а CREATE IF NOT
    // EXISTS дешёвый и идемпотентный.
    this.#createTable(db);

    const insert = db.prepare(
      `INSERT INTO ${MIGRATIONS_TABLE} (id, checksum, applied_at, execution_ms)
       VALUES (?, ?, ?, ?)`,
    );
    const remove = db.prepare(`DELETE FROM ${MIGRATIONS_TABLE} WHERE id = ?`);
    const has = db.prepare(`SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE id = ?`);

    const driver: MigrationDriver = {
      exec: (sql: string): Promise<void> => {
        db.exec(sql);
        return Promise.resolve();
      },
      record: (record: MigrationRecord): Promise<void> => {
        insert.run(record.id, record.checksum, record.appliedAt, record.executionMs);
        return Promise.resolve();
      },
      remove: (id: string): Promise<void> => {
        remove.run(id);
        return Promise.resolve();
      },
      isApplied: (id: string): Promise<boolean> => Promise.resolve(has.get(id) !== undefined),
    };

    db.exec('BEGIN IMMEDIATE');
    this.#inTransaction = true;

    try {
      const result = await work(driver);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Соединение могло уже откатиться само (например, ошибка SQL);
        // исходная ошибка важнее ошибки повторного ROLLBACK.
      }
      throw error;
    } finally {
      this.#inTransaction = false;
    }
  }

  close(): void {
    this.#db?.close();
    this.#db = null;
  }

  #createTable(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        execution_ms INTEGER NOT NULL
      );
    `);
  }
}

export function createMigrationStore(
  options: SqliteMigrationStoreOptions = {},
): SqliteMigrationStore {
  return new SqliteMigrationStore(options);
}
