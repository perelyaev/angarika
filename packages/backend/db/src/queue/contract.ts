/**
 * Публичный контракт серверной очереди.
 *
 * Пакет @angarika/db — владелец контракта и memory-эталона. Адаптеры
 * (включая @angarika/sqlite) зависят от этих типов, но не от ядра.
 *
 * Базовый QueuePort не обещает доставку: адаптер может быть at-most-once
 * (memory) или at-least-once (SQLite). Гарантия выражается отдельным
 * профилем и подтверждается контрактным сьютом.
 */

export interface QueueTask {
  id: string;
  name: string;
  payload: unknown;
  /**
   * Номер доставки, 1-based. Memory всегда отдаёт 1 (ретраев нет),
   * at-least-once адаптеры выставляют значение claim-а.
   */
  attempts?: number;
}

export type QueueHandler = (task: QueueTask) => void | Promise<void>;

export type QueueErrorHandler = (error: unknown, task: QueueTask) => void;

/**
 * Решение по задаче (ack/nack) не записано: handler отработал, но адаптер
 * не смог зафиксировать результат (например, SQLITE_BUSY).
 *
 * Отделён от ошибки handler-а: в `onError` вызывающий отличает сбой задачи
 * (`error`) от сбоя учёта (`QueueAckError`) и может, например, не считать
 * задачу проваленной.
 */
export class QueueAckError extends Error {
  readonly operation: 'ack' | 'nack';
  readonly taskId: string;
  override readonly cause: unknown;

  constructor(operation: 'ack' | 'nack', taskId: string, cause: unknown) {
    super(
      `Queue: ${operation} не записан для задачи ${taskId}: ` +
        (cause instanceof Error ? cause.message : String(cause)),
    );
    this.name = 'QueueAckError';
    this.operation = operation;
    this.taskId = taskId;
    this.cause = cause;
  }
}

export interface QueueConsumeOptions {
  /**
   * Судьба задачи уже решена адаптером до вызова колбэка.
   * Без колбэка ошибка handler-а не роняет процесс.
   */
  onError?: QueueErrorHandler;
}

export interface QueueEnqueueOptions {
  /** Одноразовый сдвиг доставки; это не расписание. */
  delayMs?: number;
}

/** Отклоняет payload больше явного лимита; undefined — лимита нет. */
export function assertQueuePayloadBytes(serialized: string, max?: number): void {
  if (max === undefined) return;
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > max) {
    throw new RangeError(`Queue: payload ${String(bytes)} B больше maxPayloadBytes=${String(max)}`);
  }
}

/**
 * Ресурс одного потребителя. Владеет только собственной подпиской:
 * не закрывает очередь и не отменяет уже начатые handler-ы.
 */
export interface QueueConsumer {
  /** Разрешается, когда потребитель остановлен и его in-flight работа завершена. */
  readonly done: Promise<void>;
  /**
   * Идемпотентно: новые захваты прекращаются, уже взятые задачи
   * дорабатывают. Не закрывает адаптер и не трогает чужих потребителей.
   */
  stop(): Promise<void>;
}

/** Только постановка задач: минимальная зависимость продюсера (например, webhook-приёмника). */
export interface QueueProducerPort {
  enqueue(name: string, payload: unknown, options?: QueueEnqueueOptions): Promise<string>;
}

export interface QueuePort extends QueueProducerPort {
  /**
   * Потребитель с собственным временем жизни. На одном инстансе адаптера
   * одновременно допустим один активный потребитель; после `stop()` можно
   * открыть следующего, пока сама очередь не закрыта.
   */
  openConsumer(handler: QueueHandler, options?: QueueConsumeOptions): Promise<QueueConsumer>;

  /**
   * @deprecated Используйте {@link QueuePort.openConsumer}.
   *
   * Совместимая обёртка 1.x: возвращает `done` потребителя. Остановить его
   * без закрытия очереди нельзя; для новых фич нужен handle.
   */
  consume(handler: QueueHandler, options?: QueueConsumeOptions): Promise<void>;

  /** Закрывает адаптер и принадлежит только его владельцу. Идемпотентно. */
  close(): Promise<void>;
}

/**
 * Профиль доставки at-least-once.
 *
 * После падения/ошибки handler-а задача может быть доставлена повторно с
 * увеличенным attempts. Гарантия не означает exactly-once: потребитель
 * обязан быть идемпотентным. Наличие DLQ этот профиль не обещает.
 */
export interface AtLeastOnceQueuePort extends QueuePort {
  readonly deliveryGuarantee: 'at-least-once';
}

export interface QueueStats {
  readonly queued: number;
  readonly reserved: number;
  readonly dead: number;
}

export interface DeadLetter {
  readonly id: string;
  readonly name: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly reason: string;
  readonly failedAt: number;
}

export interface DeadLetterPage {
  readonly entries: readonly DeadLetter[];
  readonly nextCursor?: string;
}

export interface DeadLetterListOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * Профиль DLQ поверх at-least-once: после исчерпания попыток задача
 * перестаёт доставляться и становится наблюдаемой в dead-letter списке.
 */
export interface DeadLetterQueuePort extends AtLeastOnceQueuePort {
  readonly deadLetterSupport: 'inspectable';
  stats(): Promise<QueueStats>;
  dlqList(options?: DeadLetterListOptions): Promise<DeadLetterPage>;
  /** Клон записи в обычную очередь; оригинал остаётся в журнале. */
  dlqRequeue(id: string): Promise<{ readonly taskId: string }>;
}
