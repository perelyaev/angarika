/** Офлайн-очередь — клиентская фича, а не серверный QueuePort. */

export const DEFAULT_BLOCKED_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
] as const;

/** Та же маска, что у ядра (1.13.1); тест сверяет значения. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/u;

export type OfflineMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type OfflineStatus = 'pending' | 'sent' | 'failed';

export interface OfflineMutationInput {
  readonly method: OfflineMethod;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly idempotencyKey?: string;
  readonly requestId?: string;
  /** Логический владелец очереди (например, id пользователя). */
  readonly scope?: string;
}

export interface OfflineMutationRecord {
  readonly id: string;
  readonly seq: number;
  readonly method: OfflineMethod;
  readonly url: string;
  /** Только разрешённые заголовки; auth-заголовки не сохраняются. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
  readonly requestId: string;
  readonly idempotencyKey: string;
  readonly scope: string;
  /** Хэш исходного тела: сохраняется после очистки тела у sent-записи. */
  readonly bodyHash?: string;
  /** Внутренний ключ клиентского дедупа: scope + method + url + idempotencyKey. */
  readonly dedupeKey?: string;
  attempts: number;
  status: OfflineStatus;
  /** Причина терминального отказа или последней попытки. */
  reason: string;
  statusCode: number;
  /** Усечённый фрагмент ответа для UI. */
  responseBody: string;
  /** Запись требует свежих auth-заголовков через retry(id, { headers }). */
  needsAuth: boolean;
  /** 0 — можно отправлять сейчас. */
  nextAttemptAt: number;
  readonly enqueuedAt: number;
}

export interface ReplayResult {
  readonly processed: number;
  readonly sent: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface OfflineQueueOptions {
  /** Расширение deny-list (имена/значения сравниваются в lowercase). */
  readonly blockedHeaders?: readonly string[];
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly capDelayMs?: number;
  readonly requestIdFactory?: () => string;
  readonly random?: () => number;
  /** Scope по умолчанию для новых записей. */
  readonly scope?: string;
  /** Не останавливать replay на первой непройденной записи. */
  readonly continueOnFailures?: boolean;
  /** Свежие auth-заголовки на момент отправки; не сохраняются. */
  readonly authHeaders?: () =>
    Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;
  readonly requestTimeoutMs?: number;
  readonly lockWaitMs?: number;
  readonly retentionMs?: number;
}

/**
 * @deprecated Внутренний helper очереди; не входит в поддерживаемый контракт
 * и будет удалён из root-экспортов в 2.0.0. Используйте `requestId`/`requestIdFactory`.
 */
export function generateRequestId(seq: number): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `off-${Date.now().toString(36)}-${String(seq)}`;
  return REQUEST_ID_PATTERN.test(uuid) ? uuid : `off-${Date.now().toString(36)}-${String(seq)}`;
}

/** Быстрый детерминированный FNV-1a 64-bit по байтам тела. */
export function hashBody(body: string | Uint8Array): string {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * @deprecated Внутренний helper очереди; не входит в поддерживаемый контракт
 * и будет удалён из root-экспортов в 2.0.0. Используйте `openOfflineQueue`.
 */
export function filterHeaders(
  headers: Readonly<Record<string, string>> | undefined,
  extraBlocked: readonly string[] = [],
  reserved: readonly string[] = [],
): { stored: Record<string, string>; blocked: string[] } {
  const blocked = new Set(
    [...DEFAULT_BLOCKED_HEADERS, ...extraBlocked].map((name) => name.trim().toLowerCase()),
  );
  const reservedNames = new Set(reserved.map((name) => name.trim().toLowerCase()));
  const stored: Record<string, string> = {};
  const blockedNames: string[] = [];

  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (blocked.has(lower)) {
      blockedNames.push(lower);
    } else if (reservedNames.has(lower)) {
      // Зарезервированные заголовки ставит очередь; из входа их убираем.
      continue;
    } else {
      stored[name] = value;
    }
  }

  return { stored, blocked: blockedNames };
}

export interface RetryAfter {
  readonly status: number;
  readonly reason: string;
  readonly retry: boolean;
}

/**
 * @deprecated Внутренний helper очереди; не входит в поддерживаемый контракт
 * и будет удалён из root-экспортов в 2.0.0. Используйте `openOfflineQueue`.
 */
export function classifyResponse(status: number): RetryAfter {
  if (status >= 200 && status < 300) return { status, reason: '', retry: false };
  if (status === 0) return { status, reason: 'unauthorized', retry: false };
  if (status >= 300 && status < 400) return { status, reason: 'redirect', retry: false };
  if (status === 401 || status === 403) {
    return { status, reason: 'unauthorized', retry: false };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { status, reason: 'retry', retry: true };
  }
  if (status === 409) return { status, reason: 'conflict', retry: false };
  if (status === 404) return { status, reason: 'not-found', retry: false };
  if (status === 400 || status === 422) return { status, reason: 'validation', retry: false };
  return { status, reason: 'http', retry: false };
}

/**
 * Retry-After: секунды или HTTP-дата; иначе undefined.
 *
 * @deprecated Внутренний helper очереди; не входит в поддерживаемый контракт
 * и будет удалён из root-экспортов в 2.0.0. Используйте `openOfflineQueue`.
 */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^\d+$/u.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - nowMs);
}

/**
 * @deprecated Внутренний helper очереди; не входит в поддерживаемый контракт
 * и будет удалён из root-экспортов в 2.0.0. Используйте `openOfflineQueue`.
 */
export function computeBackoff(
  attempts: number,
  options: { baseDelayMs?: number; capDelayMs?: number; random?: () => number } = {},
): number {
  const base = options.baseDelayMs ?? 1_000;
  const cap = options.capDelayMs ?? 30_000;
  const random = options.random ?? Math.random;
  const exponential = Math.min(base * 2 ** Math.max(0, attempts - 1), cap);
  const jitter = Math.floor(exponential * 0.2 * random());
  return Math.min(exponential + jitter, cap);
}
