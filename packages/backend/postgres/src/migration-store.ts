import type { MigrationDriver, MigrationRecord, MigrationStore } from '@angarika/db';
import type { PostgresQueryable } from './storage.js';

/** Таблица применённых миграций: единственный источник правды о истории. */
export const MIGRATIONS_TABLE = '_angarika_migrations';
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

interface PostgresClient extends PostgresQueryable {
  release?: () => void;
}

/**
 * Пул, который умеет выдавать отдельное соединение под транзакцию.
 * `pg.Pool` подходит как есть; PGlite — одна сессия, `connect` не нужен.
 */
export interface PostgresTransactionalPool extends PostgresQueryable {
  connect?: () => Promise<PostgresClient>;
}

export interface PostgresMigrationStoreOptions {
  /** Имя таблицы журнала; по умолчанию `_angarika_migrations`. */
  table?: string;
}

interface MigrationRow {
  id: string;
  checksum: string;
  applied_at: string;
  execution_ms: number;
  [key: string]: unknown;
}

/**
 * `MigrationStore` поверх PostgreSQL.
 *
 * Если пул умеет `connect()`, транзакция идёт на отдельном соединении (как
 * `pg.Pool`); иначе используется единственная сессия (PGlite). DDL миграции
 * транзакционен: PostgreSQL откатывает и схему, и запись журнала.
 */
export class PostgresMigrationStore implements MigrationStore {
  readonly #pool: PostgresTransactionalPool;
  readonly #table: string;
  #inTransaction = false;

  constructor(pool: PostgresTransactionalPool, options: PostgresMigrationStoreOptions = {}) {
    const table = options.table ?? MIGRATIONS_TABLE;
    if (!TABLE_NAME.test(table)) {
      throw new RangeError(
        'PostgresMigrationStore: table должен быть lower_snake_case идентификатором до 63 символов',
      );
    }
    this.#pool = pool;
    this.#table = table;
  }

  setup(): Promise<void> {
    return this.#pool
      .query(
        `CREATE TABLE IF NOT EXISTS ${this.#table} (
           id TEXT PRIMARY KEY,
           checksum TEXT NOT NULL,
           applied_at TEXT NOT NULL,
           execution_ms INTEGER NOT NULL
         )`,
      )
      .then(() => undefined);
  }

  applied(): Promise<readonly MigrationRecord[]> {
    return this.#pool
      .query(
        `SELECT id, checksum, applied_at, execution_ms
         FROM ${this.#table}
         ORDER BY applied_at, id`,
      )
      .then((result) =>
        result.rows.map((row) => {
          const record = row as unknown as MigrationRow;
          return {
            id: record.id,
            checksum: record.checksum,
            appliedAt: record.applied_at,
            executionMs: record.execution_ms,
          };
        }),
      )
      .catch((error: unknown) => {
        // До первого setup таблицы нет — это пустая история, а не сбой.
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '42P01'
        ) {
          return [];
        }
        throw error;
      });
  }

  transaction<T>(work: (driver: MigrationDriver) => Promise<T>): Promise<T> {
    if (this.#inTransaction) {
      return Promise.reject(
        new Error('PostgresMigrationStore: вложенные транзакции миграций не поддерживаются'),
      );
    }

    return this.#withConnection(async (client) => {
      await client.query('BEGIN');
      this.#inTransaction = true;

      const driver: MigrationDriver = {
        exec: async (sql: string): Promise<void> => {
          if (typeof client.exec === 'function') await client.exec(sql);
          else await client.query(sql);
        },
        record: async (record: MigrationRecord): Promise<void> => {
          await client.query(
            `INSERT INTO ${this.#table} (id, checksum, applied_at, execution_ms)
             VALUES ($1, $2, $3, $4)`,
            [record.id, record.checksum, record.appliedAt, record.executionMs],
          );
        },
        remove: async (id: string): Promise<void> => {
          await client.query(`DELETE FROM ${this.#table} WHERE id = $1`, [id]);
        },
      };

      try {
        const result = await work(driver);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Соединение могло уже откатиться само; исходная ошибка важнее.
        }
        throw error;
      } finally {
        this.#inTransaction = false;
      }
    });
  }

  async #withConnection<T>(work: (client: PostgresClient) => Promise<T>): Promise<T> {
    const client: PostgresClient =
      this.#pool.connect === undefined ? this.#pool : await this.#pool.connect();
    try {
      return await work(client);
    } finally {
      client.release?.();
    }
  }
}

export function createPostgresMigrationStore(
  pool: PostgresTransactionalPool,
  options: PostgresMigrationStoreOptions = {},
): PostgresMigrationStore {
  return new PostgresMigrationStore(pool, options);
}
