import {
  validateStandardSchemaResult,
  type SchemaIssues,
  type StandardSchemaV1,
} from './schema.js';

/** Порты, за которыми могут стоять TS, Rust/WASM или Go-sidecar. */

export type JsonSchema = unknown;

/**
 * Валидация входа: сегодня Standard Schema в TS, завтра — Rust/WASM.
 *
 * Синхронный по контракту: в горячем пути (POST с телом) промис — это лишнее
 * ветвление. Async-схемы в декларативном режиме не поддерживаются.
 */
export interface ValidatorPort {
  validate(
    schema: JsonSchema,
    value: unknown,
  ): { ok: true; value: unknown } | { ok: false; issues: SchemaIssues };
}

/**
 * Реализация по умолчанию: Standard Schema V1 напрямую, без библиотек.
 * Замена на Rust — другой объект этого интерфейса, объявления роутов не меняются.
 */
export const standardSchemaValidator: ValidatorPort = {
  validate(schema, value) {
    // Result-путь: issues — штатный ответ, без throw/catch на горячем пути.
    // AsyncSchemaError (ошибка конфигурации) по-прежнему пробрасывается.
    return validateStandardSchemaResult(schema as StandardSchemaV1, value);
  },
};

/** Крипто: JWT, HMAC, OTP. Сегодня node:crypto, позже Rust (ring/rustls). */
export interface CryptoPort {
  sign(payload: Uint8Array, key: Uint8Array): Uint8Array;
  verify(payload: Uint8Array, signature: Uint8Array, key: Uint8Array): boolean;
  randomBytes(size: number): Uint8Array;
}

/**
 * Очередь фоновых задач: сегодня in-memory, позже Go-sidecar.
 *
 * @deprecated Переходный тип 1.x. Источник истины — `@angarika/queue`:
 * там контракт владеет consumer handle и профилями at-least-once/DLQ.
 * Копия остаётся в ядре только для совместимости импортов и будет удалена
 * в 2.0. Новый код обязан импортировать типы очереди из `@angarika/queue`.
 *
 * Гарантии первого адаптера — at-most-once: задача, взятая в работу,
 * не повторяется; падение процесса теряет и её, и отложенные задачи.
 * Delay — одноразовый сдвиг, не расписание.
 */
export interface QueuePort {
  enqueue(name: string, payload: unknown, options?: { delayMs?: number }): Promise<string>;
  /**
   * Один потребитель на очередь. Resolves после close(), когда in-flight
   * задачи доработали. `consume` сам не ретраит; retry — семантика адаптера
   * (SQLite повторяет, memory — нет). Ошибка хендлера уходит в onError.
   */
  consume(handler: QueueHandler, options?: QueueConsumeOptions): Promise<void>;
  /** Новые enqueue отклоняются; готовые задачи дорабатывают, отложенные — нет. */
  close(): Promise<void>;
}

export interface QueueTask {
  id: string;
  name: string;
  payload: unknown;
  /**
   * Номер доставки, 1-based. Memory всегда отдаёт 1 (ретраев нет),
   * SQLite — значение claim-а: 1, 2, 3… Поле опционально в 1.x для
   * структурной совместимости; at-least-once адаптеры обязаны его выставлять.
   */
  attempts?: number;
}

export type QueueHandler = (task: QueueTask) => void | Promise<void>;

export type QueueErrorHandler = (error: unknown, task: QueueTask) => void;

export interface QueueConsumeOptions {
  /** Без колбэка ошибка хендлера игнорируется; задача уже считается взятой. */
  onError?: QueueErrorHandler;
}

/**
 * Key-value хранилище: сегодня память, завтра Redis/БД.
 *
 * Async по контракту: удалённый адаптер не должен менять форму вызовов.
 * Значения — JSON-совместимые; сериализацию делает адаптер, не порт.
 * `get<T>` — договорённость вызывающего: хранилище не проверяет тип.
 */
export interface StoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: StorageSetOptions): Promise<void>;
  delete(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  /** Ключи с префиксом, лексикографически — для детерминированных ответов. */
  keys(prefix?: string): Promise<readonly string[]>;
  clear(prefix?: string): Promise<void>;
}

export interface StorageSetOptions {
  /** Время жизни в миллисекундах; не задано — без TTL. */
  ttlMs?: number;
}

/** Лимит запросов: окно и ключ задаёт приложение. */
export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Время сброса окна, миллисекунды Unix. */
  resetAt: number;
}

/**
 * Rate limit как порт: in-memory в v1.0, Redis — в v1.x без изменения
 * прикладного кода. Async, потому что удалённый адаптер не должен менять
 * форму вызова. Реализация обязана быть атомарной по ключу.
 */
export interface RateLimitPort {
  consume(key: string, options: RateLimitOptions): Promise<RateLimitResult>;
}
