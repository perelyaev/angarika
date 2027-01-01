/* eslint-disable @typescript-eslint/require-await -- синхронный адаптер возвращает Promise по async-контракту порта. */
import type { JsonValue } from '../outbox/outbox.js';

export type IdempotencyStatus = 'in_progress' | 'completed' | 'failed';

export interface IdempotencyRecord {
  readonly scope: string;
  readonly key: string;
  readonly requestHash: string;
  readonly status: IdempotencyStatus;
  readonly response: JsonValue | null;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type IdempotencyBegin =
  | { readonly kind: 'started' }
  | { readonly kind: 'replay'; readonly response: JsonValue }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'in_progress' };

export interface IdempotencyBeginInput {
  readonly scope: string;
  readonly key: string;
  readonly requestHash: string;
  readonly now?: number;
  readonly expiresAt: number;
}

export interface IdempotencyCompleteInput {
  readonly scope: string;
  readonly key: string;
  readonly response: JsonValue;
}

export interface IdempotencyStorePort {
  begin(input: IdempotencyBeginInput): Promise<IdempotencyBegin>;
  complete(input: IdempotencyCompleteInput): Promise<void>;
  fail(scope: string, key: string): Promise<void>;
  get(scope: string, key: string): Promise<IdempotencyRecord | undefined>;
  prune(now?: number): Promise<number>;
}

/**
 * Идемпотентность команд: одинаковый ключ + тот же requestHash отдаёт
 * сохранённый ответ, другой hash — конфликт, незавершённая запись — in_progress.
 */
export class MemoryIdempotencyStore implements IdempotencyStorePort {
  readonly #records = new Map<string, IdempotencyRecord>();
  readonly #now: () => number;

  constructor(options: { readonly now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  async begin(input: IdempotencyBeginInput): Promise<IdempotencyBegin> {
    const now = input.now ?? this.#now();
    const existing = this.#records.get(recordKey(input.scope, input.key));
    if (existing !== undefined) {
      if (existing.expiresAt <= now) {
        this.#records.delete(recordKey(input.scope, input.key));
      } else if (existing.requestHash !== input.requestHash) {
        return { kind: 'conflict' };
      } else if (existing.status === 'completed') {
        return { kind: 'replay', response: existing.response ?? null };
      } else if (existing.status === 'in_progress') {
        return { kind: 'in_progress' };
      } else {
        // failed: тот же запрос можно повторить.
        this.#records.delete(recordKey(input.scope, input.key));
      }
    }
    this.#records.set(recordKey(input.scope, input.key), {
      scope: input.scope,
      key: input.key,
      requestHash: input.requestHash,
      status: 'in_progress',
      response: null,
      createdAt: now,
      expiresAt: input.expiresAt,
    });
    return { kind: 'started' };
  }

  async complete(input: IdempotencyCompleteInput): Promise<void> {
    const key = recordKey(input.scope, input.key);
    const record = this.#records.get(key);
    if (record === undefined) return;
    this.#records.set(key, {
      ...record,
      status: 'completed',
      response: input.response,
    });
  }

  async fail(scope: string, key: string): Promise<void> {
    const record = this.#records.get(recordKey(scope, key));
    if (record === undefined) return;
    this.#records.set(recordKey(scope, key), { ...record, status: 'failed' });
  }

  async get(scope: string, key: string): Promise<IdempotencyRecord | undefined> {
    return this.#records.get(recordKey(scope, key));
  }

  async prune(now = this.#now()): Promise<number> {
    let removed = 0;
    for (const [key, record] of this.#records) {
      if (record.expiresAt <= now) {
        this.#records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

function recordKey(scope: string, key: string): string {
  return `${scope}\u0000${key}`;
}
