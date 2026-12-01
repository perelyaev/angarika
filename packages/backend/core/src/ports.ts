/** Порты, за которыми могут стоять TS, Rust/WASM или Go-sidecar. */

export type JsonSchema = unknown;

/** Валидация входа: сегодня zod, завтра — Rust/WASM. */
export interface ValidatorPort {
  validate(
    schema: JsonSchema,
    value: unknown,
  ): { ok: true; value: unknown } | { ok: false; issues: unknown[] };
}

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
