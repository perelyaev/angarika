import type { MaybePromise } from './maybe-promise.js';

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
  ): MaybePromise<unknown>;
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
  }): MaybePromise<AdminIdempotencyBegin>;
  complete(input: {
    readonly scope: string;
    readonly key: string;
    readonly response: AdminJsonValue;
  }): MaybePromise<void>;
  fail(scope: string, key: string): MaybePromise<void>;
}

/**
 * Набор хранилищ Admin. Структурно совместим с `UserStorePort`,
 * `SessionStorePort`, `AuditStorePort` из `@angarika/db`; admin не импортирует
 * db, чтобы оставаться автономным пакетом.
 */
export interface AdminStoragePort {
  readonly users: AdminUsersPort;
  readonly sessions: AdminSessionsPort;
  readonly audit: AdminAuditPort;
  readonly mfa: AdminMfaPort;
  /** Освободить соединения; вызывается из `Admin.close()`. */
  close?(): MaybePromise<void>;
}

export interface AdminUsersPort {
  list(): MaybePromise<readonly AdminUserRecord[]>;
  read(id: string): MaybePromise<AdminUserRecord | undefined>;
  readByName(username: string): MaybePromise<AdminUserRecord | undefined>;
  insert(record: AdminUserInsert): MaybePromise<void>;
  updateRole(id: string, role: string): MaybePromise<void>;
  updateDisabled(id: string, disabledAt: string | null): MaybePromise<void>;
  updatePasswordHash(id: string, passwordHash: string): MaybePromise<void>;
  /** Возвращает число изменённых строк: 0 — секрет уже перезаписан. */
  replaceTotpSecretIfUnchanged(id: string, stored: string, next: string): MaybePromise<number>;
  ownerCount(): MaybePromise<number>;
  count(): MaybePromise<number>;
}

export interface AdminUserRecord {
  readonly id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly role: string;
  readonly totp_secret: string | null;
  readonly totp_enabled_at: string | null;
  readonly disabled_at: string | null;
  readonly created_at: string;
  readonly created_by: string;
}

export interface AdminUserInsert {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: string;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface AdminSessionsPort {
  lookupFromCookieHeader(header: string | null): MaybePromise<AdminSessionLookup>;
  create(input: AdminCreateSessionInput): MaybePromise<AdminCreatedSession>;
  delete(tokenHash: string): MaybePromise<void>;
  deleteExpired?(now: string): MaybePromise<void>;
  list(actorId: string | undefined, currentSessionId?: string): MaybePromise<readonly unknown[]>;
  revokeOne(sessionId: string, actorId?: string): MaybePromise<number>;
  revokeAll(actorId: string): MaybePromise<number>;
  revokeOthers(actorId: string, sessionId?: string): MaybePromise<number>;
  clearCookie(): string;
}

export interface AdminSessionLookup {
  readonly kind: 'none' | 'invalid' | 'expired' | 'valid';
  readonly actorId?: string;
  readonly csrfToken?: string;
  readonly expiresAt?: string;
  readonly tokenHash?: string;
  readonly sessionId?: string;
}

export interface AdminCreateSessionInput {
  readonly actorId: string;
  readonly nowMs: number;
  readonly priorTokenHash?: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface AdminCreatedSession {
  readonly csrfToken: string;
  readonly expiresAt: string;
  readonly cookie: string;
}

export interface AdminAuditEventLike {
  readonly id: number;
  readonly at: string;
  readonly actorId: string;
  readonly actorUsername?: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly details?: unknown;
}

export interface AdminAuditPageLike {
  readonly items: readonly AdminAuditEventLike[];
  readonly nextCursor?: number;
}

export interface AdminAuditPort {
  append(input: AdminAuditAppendInput): MaybePromise<void>;
  prune(options?: {
    readonly olderThanDays?: number;
    readonly maxRows?: number;
  }): MaybePromise<number>;
  list(options?: AdminAuditQuery): MaybePromise<AdminAuditPageLike>;
  export(options?: AdminAuditExportQuery): MaybePromise<readonly AdminAuditEventLike[]>;
}

export interface AdminAuditAppendInput {
  readonly at: Date;
  readonly actorId: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly details?: unknown;
}

export interface AdminAuditQuery {
  readonly limit?: number;
  readonly before?: number;
  readonly result?: 'ok' | 'error';
  readonly commandId?: string;
  readonly actorUsername?: string;
}

export interface AdminAuditExportQuery {
  readonly since?: string;
  readonly until?: string;
  readonly commandId?: string;
  readonly result?: 'ok' | 'error';
  readonly actorUsername?: string;
  readonly limit?: number;
}

export interface AdminCreatedMfaChallenge {
  readonly token: string;
  readonly expiresAt: string;
}

export interface AdminMfaChallengeRow {
  readonly token_hash: string;
  readonly actor_id: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly attempts: number;
}

export interface AdminMfaPort {
  create(actorId: string, nowMs: number): MaybePromise<AdminCreatedMfaChallenge>;
  find(tokenHash: string): MaybePromise<AdminMfaChallengeRow | undefined>;
  incrementAttempts(tokenHash: string): MaybePromise<void>;
  delete(tokenHash: string): MaybePromise<void>;
  deleteForActor(actorId: string): MaybePromise<number>;
  setPendingSecret(userId: string, storedSecret: string): MaybePromise<void>;
  enable(userId: string, enabledAt: string): MaybePromise<void>;
  disable(userId: string): MaybePromise<void>;
  claimTotpStep(userId: string, step: number): MaybePromise<boolean>;
  countRecoveryCodes(userId: string): MaybePromise<number>;
  replaceRecoveryCodes(
    userId: string,
    codes: readonly string[],
    createdAt: string,
  ): MaybePromise<void>;
  clearRecoveryCodes(userId: string): MaybePromise<void>;
  consumeRecoveryCode(code: string, at: string, userId: string): MaybePromise<boolean>;
}

/** Транзакционная граница: `BEGIN`/`COMMIT`/`ROLLBACK` внешнего хранилища. */
export interface AdminTransactionPort {
  run<T>(work: () => MaybePromise<T>): MaybePromise<T>;
}
