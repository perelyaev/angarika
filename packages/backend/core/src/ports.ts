import type { SchemaIssues, StandardSchemaV1 } from './schema.js';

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
    const result = (schema as StandardSchemaV1)['~standard'].validate(value);

    if (result instanceof Promise) {
      // Не бросаем отсюда: порт не знает про HttpError, решение — за ядром.
      throw new TypeError('Async-схемы не поддерживаются в декларативном режиме');
    }

    if ('issues' in result) {
      return { ok: false, issues: result.issues };
    }

    return { ok: true, value: result.value };
  },
};

/** Крипто: JWT, HMAC, OTP. Сегодня node:crypto, позже Rust (ring/rustls). */
export interface CryptoPort {
  sign(payload: Uint8Array, key: Uint8Array): Uint8Array;
  verify(payload: Uint8Array, signature: Uint8Array, key: Uint8Array): boolean;
  randomBytes(size: number): Uint8Array;
}

/** Очередь фоновых задач: сегодня in-memory, позже Go-sidecar. */
export interface QueuePort {
  enqueue(name: string, payload: unknown, options?: { delayMs?: number }): Promise<string>;
  close(): Promise<void>;
}
