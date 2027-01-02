import type { IdempotencyStorePort, OutboxStorePort, UnitOfWorkPort } from '@angarika/db';

/**
 * Контекст транзакции для `work`: порты плюс сам `tx`.
 *
 * `tx` нужен приложению, чтобы писать свои модели в ту же транзакцию, что и
 * outbox. Без него пользовательские записи уходили бы вне `$transaction`, и
 * откат команды оставлял бы их в базе.
 */
export interface PrismaUnitOfWorkContext {
  readonly outbox: OutboxStorePort;
  readonly idempotency: IdempotencyStorePort;
  readonly tx: PrismaTransactionLike;
}

/**
 * Минимальная поверхность Prisma-транзакции, которая нужна адаптеру.
 *
 * Структурный тип вместо импорта из `@prisma/client`: сгенерированный клиент
 * живёт в приложении пользователя, а не в этом пакете. Так адаптер работает с
 * Prisma 7 и 8 одновременно — обе версии отдают в `$transaction` объект с
 * `$executeRawUnsafe` и `$queryRawUnsafe`.
 */
export interface PrismaTransactionLike {
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

/**
 * Клиент Prisma, которым пользуется адаптер.
 *
 * Только `$transaction` — остальное адаптер делает через raw SQL, поэтому
 * пользовательские модели и `prisma generate` для работы адаптера не нужны.
 */
export interface PrismaClientLike {
  $transaction<T>(
    fn: (tx: PrismaTransactionLike) => Promise<T>,
    options?: {
      readonly maxWait?: number;
      readonly timeout?: number;
      readonly isolationLevel?: string;
    },
  ): Promise<T>;
}

/** Параметры транзакции, которые адаптер передаёт в `$transaction`. */
export interface PrismaTransactionOptions {
  /** Сколько ждать свободное соединение из пула, мс. */
  readonly maxWait?: number;
  /** Предельное время транзакции, мс. */
  readonly timeout?: number;
  /** `Prisma.TransactionIsolationLevel.*`; по умолчанию — настройка БД. */
  readonly isolationLevel?: string;
}

export interface PrismaUnitOfWorkOptions {
  readonly prisma: PrismaClientLike;
  /**
   * Фабрики, привязанные к конкретной транзакции. Обязательны: без них
   * outbox и idempotency писали бы вне `$transaction`, и откат команды
   * оставлял бы «висящее» сообщение — ровно та ошибка, от которой
   * UnitOfWork должен защищать.
   */
  readonly outbox: PrismaScopedOutbox;
  readonly idempotency: PrismaScopedIdempotency;
  readonly transaction?: PrismaTransactionOptions;
}

/** Outbox, привязанный к одной транзакции Prisma. */
export type PrismaScopedOutbox = (tx: PrismaTransactionLike) => OutboxStorePort;

/** Idempotency, привязанная к одной транзакции Prisma. */
export type PrismaScopedIdempotency = (tx: PrismaTransactionLike) => IdempotencyStorePort;

/**
 * `UnitOfWorkPort` поверх интерактивной транзакции Prisma.
 *
 * Всё, что делает `work`, выполняется на одном соединении внутри
 * `$transaction`: outbox и idempotency пишут в ту же транзакцию, поэтому
 * «команда + outbox» либо фиксируются вместе, либо откатываются вместе.
 * Исключение внутри `work` откатывает транзакцию — Prisma делает это сама.
 */
export class PrismaUnitOfWork implements UnitOfWorkPort {
  readonly #prisma: PrismaClientLike;
  readonly #outbox: PrismaScopedOutbox;
  readonly #idempotency: PrismaScopedIdempotency;
  readonly #transaction: PrismaTransactionOptions;

  constructor(options: PrismaUnitOfWorkOptions) {
    this.#prisma = options.prisma;
    this.#outbox = options.outbox;
    this.#idempotency = options.idempotency;
    this.#transaction = options.transaction ?? {};
  }

  async run<T>(work: (transaction: PrismaUnitOfWorkContext) => Promise<T>): Promise<T> {
    const options = {
      ...(this.#transaction.maxWait === undefined ? {} : { maxWait: this.#transaction.maxWait }),
      ...(this.#transaction.timeout === undefined ? {} : { timeout: this.#transaction.timeout }),
      ...(this.#transaction.isolationLevel === undefined
        ? {}
        : { isolationLevel: this.#transaction.isolationLevel }),
    };
    return this.#prisma.$transaction(
      async (tx) =>
        work({
          outbox: this.#outbox(tx),
          idempotency: this.#idempotency(tx),
          tx,
        }),
      options,
    );
  }
}

export function createPrismaUnitOfWork(options: PrismaUnitOfWorkOptions): PrismaUnitOfWork {
  return new PrismaUnitOfWork(options);
}
