export type AdminJsonValue =
  string | number | boolean | null | AdminJsonValue[] | { readonly [key: string]: AdminJsonValue };

/** Структурный порт outbox: совместим с `OutboxStorePort` из @angarika/db. */
export interface AdminOutboxPort {
  enqueue(
    input: {
      readonly topic: string;
      readonly payload: AdminJsonValue;
      readonly availableAt?: number;
      readonly maxAttempts?: number;
    },
    now?: number,
  ): Promise<unknown>;
}

export type AdminIdempotencyBegin =
  | { readonly kind: 'started' }
  | { readonly kind: 'replay'; readonly response: AdminJsonValue }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'in_progress' };

/** Структурный порт идемпотентности: совместим с `IdempotencyStorePort`. */
export interface AdminIdempotencyPort {
  begin(input: {
    readonly scope: string;
    readonly key: string;
    readonly requestHash: string;
    readonly now?: number;
    readonly expiresAt: number;
  }): Promise<AdminIdempotencyBegin>;
  complete(input: {
    readonly scope: string;
    readonly key: string;
    readonly response: AdminJsonValue;
  }): Promise<void>;
  fail(scope: string, key: string): Promise<void>;
}
