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
  /** Учитывает попытку: увеличивает счётчик, если лимит не исчерпан. */
  consume(key: string, options: RateLimitOptions): Promise<RateLimitResult>;
  /**
   * Текущее состояние ключа без учёта попытки: истёкшее окно считается
   * чистым. Нужен для проверки блокировки перед дорогой работой (scrypt,
   * TOTP) — consume там сжигал бы лимит на каждый запрос.
   */
  peek(key: string, options: RateLimitOptions): Promise<RateLimitResult>;
  /** Сбрасывает окно ключа: успешный вход не должен оставлять счётчик неудач. */
  reset(key: string): Promise<void>;
}
