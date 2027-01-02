import type { IdempotencyStorePort, OutboxStorePort, UnitOfWorkPort } from '@angarika/db';
import type { PostgresClient, PostgresTransactionalPool } from './migration-store.js';
import type { PostgresIdempotencyOptions } from './idempotency.js';
import { postgresIdempotencyOnClient } from './idempotency.js';
import type { PostgresOutboxOptions } from './outbox.js';
import { postgresOutboxOnClient } from './outbox.js';

export interface PostgresUnitOfWorkOptions {
  readonly pool: PostgresTransactionalPool;
  /**
   * Параметры таблиц. Порты создаются **на соединении транзакции**, а не на
   * пуле: иначе их записи уходят вне `BEGIN` и не откатываются вместе с
   * командой.
   */
  readonly outbox?: PostgresOutboxOptions;
  readonly idempotency?: PostgresIdempotencyOptions;
}

/**
 * `UnitOfWorkPort` поверх PostgreSQL.
 *
 * Если пул умеет `connect()` (`pg.Pool`), транзакция берёт **выделенное
 * соединение** и отпускает его в конце. Без этого `BEGIN`/`COMMIT` уходили бы
 * на разные соединения пула: команда коммитилась бы, а outbox-сообщение
 * откатывалось — или наоборот. PGlite — одна сессия, `connect` не нужен.
 *
 * Outbox и idempotency создаются на этом соединении при каждом `run`:
 * переданные снаружи экземпляры держат пул и писали бы мимо транзакции.
 */
export class PostgresUnitOfWork implements UnitOfWorkPort {
  readonly #pool: PostgresTransactionalPool;
  readonly #outboxOptions: PostgresOutboxOptions;
  readonly #idempotencyOptions: PostgresIdempotencyOptions;
  #inTransaction = false;
  #initialized: Promise<void> | undefined;

  constructor(options: PostgresUnitOfWorkOptions) {
    this.#pool = options.pool;
    this.#outboxOptions = options.outbox ?? {};
    this.#idempotencyOptions = options.idempotency ?? {};
  }

  /**
   * Создаёт таблицы outbox и idempotency. Идемпотентно и лениво: первый `run`
   * дожидается схемы, поэтому отдельный вызов не обязателен.
   */
  init(): Promise<void> {
    this.#initialized ??= (async () => {
      await postgresOutboxOnClient(this.#pool, this.#outboxOptions).init();
      await postgresIdempotencyOnClient(this.#pool, this.#idempotencyOptions).init();
    })();
    return this.#initialized;
  }

  async run<T>(
    work: (transaction: {
      readonly outbox: OutboxStorePort;
      readonly idempotency: IdempotencyStorePort;
    }) => Promise<T>,
  ): Promise<T> {
    // Флаг ставится синхронно до первого await: иначе два вызова в одном тике
    // перемешают операции на единственной сессии PGlite.
    if (this.#inTransaction) {
      throw new Error('PostgresUnitOfWork: вложенные транзакции не поддерживаются');
    }
    this.#inTransaction = true;
    try {
      await this.init();
      return await this.#runTransaction(work);
    } finally {
      this.#inTransaction = false;
    }
  }

  async #runTransaction<T>(
    work: (transaction: {
      readonly outbox: OutboxStorePort;
      readonly idempotency: IdempotencyStorePort;
    }) => Promise<T>,
  ): Promise<T> {
    const client: PostgresClient =
      this.#pool.connect === undefined ? this.#pool : await this.#pool.connect();
    let releaseError: Error | undefined;

    try {
      await client.query('BEGIN');
    } catch (error) {
      client.release?.(error instanceof Error ? error : undefined);
      throw error;
    }

    try {
      const result = await work({
        outbox: postgresOutboxOnClient(client, this.#outboxOptions),
        idempotency: postgresIdempotencyOnClient(client, this.#idempotencyOptions),
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        // Исходная ошибка важнее повторного ROLLBACK, но соединение с
        // сломанной транзакцией нельзя возвращать в пул чистым.
        releaseError =
          rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
      }
      if (error instanceof Error) releaseError ??= error;
      throw error;
    } finally {
      client.release?.(releaseError);
    }
  }
}

export function createPostgresUnitOfWork(options: PostgresUnitOfWorkOptions): PostgresUnitOfWork {
  return new PostgresUnitOfWork(options);
}
