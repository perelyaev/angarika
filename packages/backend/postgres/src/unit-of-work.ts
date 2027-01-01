import type { IdempotencyStorePort, OutboxStorePort, UnitOfWorkPort } from '@angarika/db';
import type { PostgresQueryable } from './storage.js';

export interface PostgresUnitOfWorkOptions {
  readonly pool: PostgresQueryable;
  readonly outbox: OutboxStorePort;
  readonly idempotency: IdempotencyStorePort;
}

/**
 * `BEGIN/COMMIT` на переданном pool. Для `pg.Pool` нужен выделенный клиент
 * (`pool.connect()`), иначе транзакция может уехать на другое соединение.
 */
export class PostgresUnitOfWork implements UnitOfWorkPort {
  readonly #pool: PostgresQueryable;
  readonly #outbox: OutboxStorePort;
  readonly #idempotency: IdempotencyStorePort;

  constructor(options: PostgresUnitOfWorkOptions) {
    this.#pool = options.pool;
    this.#outbox = options.outbox;
    this.#idempotency = options.idempotency;
  }

  async run<T>(
    work: (transaction: {
      readonly outbox: OutboxStorePort;
      readonly idempotency: IdempotencyStorePort;
    }) => Promise<T>,
  ): Promise<T> {
    await this.#exec('BEGIN');
    try {
      const result = await work({ outbox: this.#outbox, idempotency: this.#idempotency });
      await this.#exec('COMMIT');
      return result;
    } catch (error) {
      try {
        await this.#exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }

  async #exec(sql: string): Promise<void> {
    if (this.#pool.exec !== undefined) await this.#pool.exec(sql);
    else await this.#pool.query(sql);
  }
}

export function createPostgresUnitOfWork(options: PostgresUnitOfWorkOptions): PostgresUnitOfWork {
  return new PostgresUnitOfWork(options);
}
