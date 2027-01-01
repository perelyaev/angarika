import type { IdempotencyStorePort } from '../idempotency/idempotency.js';
import type { OutboxStorePort } from '../outbox/outbox.js';

export interface UnitOfWorkContext {
  readonly outbox: OutboxStorePort;
  readonly idempotency: IdempotencyStorePort;
}

/**
 * Транзакционная граница для «команда + аудит + idempotency + outbox».
 * Конкретный адаптер решает, что именно атомарно (БД/очередь).
 */
export interface UnitOfWorkPort {
  run<T>(work: (transaction: UnitOfWorkContext) => Promise<T>): Promise<T>;
}

export interface MemoryUnitOfWorkOptions {
  readonly outbox: OutboxStorePort;
  readonly idempotency: IdempotencyStorePort;
}

/** Memory-композиция без реального rollback: для тестов и прототипов. */
export class MemoryUnitOfWork implements UnitOfWorkPort {
  readonly #outbox: OutboxStorePort;
  readonly #idempotency: IdempotencyStorePort;

  constructor(options: MemoryUnitOfWorkOptions) {
    this.#outbox = options.outbox;
    this.#idempotency = options.idempotency;
  }

  async run<T>(work: (transaction: UnitOfWorkContext) => Promise<T>): Promise<T> {
    return work({ outbox: this.#outbox, idempotency: this.#idempotency });
  }
}
