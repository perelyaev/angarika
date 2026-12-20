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
