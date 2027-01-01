import type { DatabaseSync } from 'node:sqlite';
import type { IdempotencyStorePort, OutboxStorePort, UnitOfWorkPort } from '@angarika/db';

export interface SqliteUnitOfWorkOptions {
  readonly db: DatabaseSync;
  readonly outbox: OutboxStorePort;
  readonly idempotency: IdempotencyStorePort;
}

/**
 * SQLite-транзакция для outbox/idempotency. Все порты должны использовать
 * тот же `db`; вложенные транзакции не поддерживаются.
 */
export class SqliteUnitOfWork implements UnitOfWorkPort {
  readonly #db: DatabaseSync;
  readonly #outbox: OutboxStorePort;
  readonly #idempotency: IdempotencyStorePort;

  constructor(options: SqliteUnitOfWorkOptions) {
    this.#db = options.db;
    this.#outbox = options.outbox;
    this.#idempotency = options.idempotency;
  }

  async run<T>(
    work: (transaction: {
      readonly outbox: OutboxStorePort;
      readonly idempotency: IdempotencyStorePort;
    }) => Promise<T>,
  ): Promise<T> {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = await work({ outbox: this.#outbox, idempotency: this.#idempotency });
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }
}

export function createSqliteUnitOfWork(options: SqliteUnitOfWorkOptions): SqliteUnitOfWork {
  return new SqliteUnitOfWork(options);
}
