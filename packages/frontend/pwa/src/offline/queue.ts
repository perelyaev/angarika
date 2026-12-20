/* eslint-disable @typescript-eslint/no-deprecated -- внутренние helper'ы используются самой очередью */
import {
  REQUEST_ID_PATTERN,
  classifyResponse,
  computeBackoff,
  filterHeaders,
  generateRequestId,
  parseRetryAfter,
  type OfflineMutationInput,
  type OfflineMutationRecord,
  type OfflineQueueOptions,
  type OfflineStatus,
  type ReplayResult,
} from './contract.js';
import { openIndexedDbOfflineStore, type OfflineStore } from './store.js';

export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown>;
}

export interface OfflineQueueRuntimeOptions extends OfflineQueueOptions {
  readonly store: OfflineStore;
  readonly lockName?: string;
  readonly lockRetryMs?: number;
  readonly heartbeatMs?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly fetch?: typeof fetch;
  readonly isOnline?: () => boolean;
  /** false — не планировать повторную попытку взять лок (для тестов/SSR). */
  readonly autoRetry?: boolean;
  readonly locks?: LockManagerLike;
  readonly schedule?: (callback: () => void, ms: number) => unknown;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onError?: (error: unknown) => void;
  /** Имя заголовка Idempotency-Key; по умолчанию `idempotency-key`. */
  readonly idempotencyHeader?: string;
}

export interface OfflineListOptions {
  readonly status?: OfflineStatus | 'all';
}

export interface OfflineQueue {
  enqueue(input: OfflineMutationInput): Promise<OfflineMutationRecord>;
  replay(options?: { readonly continueOnFailures?: boolean }): Promise<ReplayResult>;
  retry(
    id: string,
    options?: { readonly headers?: Readonly<Record<string, string>> },
  ): Promise<OfflineMutationRecord>;
  get(id: string): Promise<OfflineMutationRecord | undefined>;
  list(options?: OfflineListOptions): Promise<OfflineMutationRecord[]>;
  clear(scope?: string): Promise<number>;
  discard(id: string): Promise<void>;
}

interface Runtime {
  readonly store: OfflineStore;
  readonly now: () => number;
  readonly fetchFn: typeof fetch;
  readonly online: () => boolean;
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly capDelayMs: number;
  readonly random: () => number;
  readonly blockedHeaders: readonly string[];
  readonly requestIdFactory: (seq: number) => string;
  readonly idempotencyHeader: string;
  readonly scope: string;
  readonly continueOnFailures: boolean;
  readonly authHeaders:
    | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>)
    | undefined;
  readonly requestTimeoutMs: number;
  readonly lockWaitMs: number;
  readonly retentionMs: number;
}

const OPENED = Symbol('opened');
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;

function newId(): string {
  return `mut-${generateRequestId(0)}`;
}

function createRuntime(options: OfflineQueueRuntimeOptions): Runtime {
  const fetchFn = options.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new TypeError('offline queue: fetch недоступен');
  }

  return {
    store: options.store,
    now: options.now ?? (() => Date.now()),
    fetchFn,
    online:
      options.isOnline ??
      (() => {
        if (typeof navigator === 'undefined') return true;
        const onLine = (navigator as unknown as { onLine?: boolean }).onLine;
        return onLine ?? true;
      }),
    maxAttempts: options.maxAttempts ?? 5,
    baseDelayMs: options.baseDelayMs ?? 1_000,
    capDelayMs: options.capDelayMs ?? 30_000,
    random: options.random ?? Math.random,
    blockedHeaders: options.blockedHeaders ?? [],
    requestIdFactory: options.requestIdFactory ?? generateRequestId,
    idempotencyHeader: options.idempotencyHeader ?? 'idempotency-key',
    scope: options.scope ?? '',
    continueOnFailures: options.continueOnFailures === true,
    authHeaders: options.authHeaders,
    requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    lockWaitMs: options.lockWaitMs ?? 10_000,
    retentionMs: options.retentionMs ?? DEFAULT_RETENTION_MS,
  };
}

function mergeHeaders(
  stored: Readonly<Record<string, string>>,
  transient: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(stored)) {
    merged[name.toLowerCase()] = value;
  }
  for (const [name, value] of Object.entries(transient ?? {})) {
    merged[name.toLowerCase()] = value;
  }
  return merged;
}

function responseSnippet(text: string): string {
  return text.slice(0, 2_048);
}

async function attempt(
  record: OfflineMutationRecord,
  headersForSend: Readonly<Record<string, string>>,
  runtime: Runtime,
): Promise<OfflineMutationRecord> {
  const attempts = record.attempts + 1;
  const now = runtime.now();
  const reservedNames = new Set([
    'x-request-id',
    'idempotency-key',
    runtime.idempotencyHeader.toLowerCase(),
  ]);
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(headersForSend)) {
    if (!reservedNames.has(key.toLowerCase())) headers[key] = value;
  }
  headers['x-request-id'] = record.requestId;
  if (record.idempotencyKey !== '') {
    headers[runtime.idempotencyHeader] = record.idempotencyKey;
  }

  let response: Response | undefined;
  try {
    const signal =
      runtime.requestTimeoutMs > 0 && typeof AbortSignal !== 'undefined'
        ? AbortSignal.timeout(runtime.requestTimeoutMs)
        : undefined;
    response = await runtime.fetchFn(record.url, {
      method: record.method,
      headers,
      credentials: 'same-origin',
      redirect: 'manual',
      ...(signal === undefined ? {} : { signal }),
      ...(record.body === '' ? {} : { body: record.body as BodyInit }),
    });
  } catch {
    response = undefined;
  }

  if (response === undefined) {
    if (attempts >= runtime.maxAttempts) {
      return {
        ...record,
        attempts,
        status: 'failed',
        reason: 'network',
        statusCode: 0,
        responseBody: '',
        nextAttemptAt: 0,
      };
    }
    return {
      ...record,
      attempts,
      status: 'pending',
      reason: 'network',
      statusCode: 0,
      responseBody: '',
      nextAttemptAt:
        now +
        computeBackoff(attempts, {
          baseDelayMs: runtime.baseDelayMs,
          capDelayMs: runtime.capDelayMs,
          random: runtime.random,
        }),
    };
  }

  const text = await response.text().catch(() => '');
  const body = responseSnippet(text);
  const classification = classifyResponse(response.status);

  if (classification.status >= 200 && classification.status < 300) {
    return {
      ...record,
      attempts,
      status: 'sent',
      reason: '',
      statusCode: response.status,
      responseBody: body,
      nextAttemptAt: 0,
      // После успеха тело больше не нужно и может содержать PII.
      body: '',
    };
  }

  if (!classification.retry) {
    return {
      ...record,
      attempts,
      status: 'failed',
      reason: classification.reason,
      statusCode: response.status,
      responseBody: body,
      nextAttemptAt: 0,
    };
  }

  const retryAfter = parseRetryAfter(response.headers.get('retry-after'), now);
  // Явный Retry-After сервера не срезаем cap-ом; cap — только для нашего backoff.
  const delay =
    retryAfter ??
    computeBackoff(attempts, {
      baseDelayMs: runtime.baseDelayMs,
      capDelayMs: runtime.capDelayMs,
      random: runtime.random,
    });

  if (attempts >= runtime.maxAttempts) {
    return {
      ...record,
      attempts,
      status: 'failed',
      reason: 'max-attempts',
      statusCode: response.status,
      responseBody: body,
      nextAttemptAt: 0,
    };
  }

  return {
    ...record,
    attempts,
    status: 'pending',
    reason: 'retry',
    statusCode: response.status,
    responseBody: body,
    nextAttemptAt: now + delay,
  };
}

export function createOfflineQueue(options: OfflineQueueRuntimeOptions): OfflineQueue {
  const runtime = createRuntime(options);
  const locks = options.locks ?? defaultLocks();
  const lockName = options.lockName ?? 'angarika-offline-replay';
  const lockRetryMs = options.lockRetryMs ?? 2_000;
  const heartbeatMs = options.heartbeatMs ?? 5_000;
  const ttlMs = options.ttlMs ?? 30_000;
  const schedule = options.schedule ?? ((callback, ms) => setTimeout(callback, ms));
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  let lockedTimer: unknown;

  const scheduleLockedRetry = (replayOptions: { readonly continueOnFailures?: boolean }): void => {
    if (options.autoRetry === false) return;
    if (lockedTimer !== undefined) return;
    lockedTimer = schedule(() => {
      lockedTimer = undefined;
      void queue.replay(replayOptions);
    }, lockRetryMs);
  };

  const lockedResult = async (replayOptions: {
    readonly continueOnFailures?: boolean;
  }): Promise<ReplayResult> => {
    const pending = await runtime.store.countPending(runtime.scope);
    scheduleLockedRetry(replayOptions);
    return { processed: pending, sent: 0, failed: 0, skipped: pending };
  };

  const runReplay = async (continueOnFailures: boolean): Promise<ReplayResult> => {
    const now = runtime.now();
    if (runtime.retentionMs > 0) {
      await runtime.store
        .prune(now - runtime.retentionMs, ['sent', 'failed'], runtime.scope)
        .catch(() => 0);
    }
    const pending = await runtime.store.listPending(runtime.scope);

    if (!runtime.online()) {
      return { processed: pending.length, sent: 0, failed: 0, skipped: pending.length };
    }

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let barrier = false;

    for (const record of pending) {
      if (barrier) {
        skipped += 1;
        continue;
      }
      const currentNow = runtime.now();
      if (record.nextAttemptAt > currentNow) {
        skipped += 1;
        if (!continueOnFailures) barrier = true;
        continue;
      }

      let headersForSend: Readonly<Record<string, string>> = record.headers;
      let transientAuth = false;
      if (record.needsAuth) {
        if (runtime.authHeaders === undefined) {
          skipped += 1;
          if (!continueOnFailures) barrier = true;
          continue;
        }
        try {
          const fresh = await runtime.authHeaders();
          headersForSend = mergeHeaders(record.headers, fresh);
          transientAuth = true;
        } catch {
          skipped += 1;
          if (!continueOnFailures) barrier = true;
          continue;
        }
      }

      const attempted = await attempt(record, headersForSend, runtime);
      const updated: OfflineMutationRecord =
        transientAuth && attempted.status === 'sent'
          ? { ...attempted, needsAuth: false }
          : attempted;
      await runtime.store.put(updated);
      if (updated.status === 'sent') sent += 1;
      else if (updated.status === 'failed') failed += 1;
      else skipped += 1;
      if (updated.status !== 'sent' && !continueOnFailures) barrier = true;
    }

    return { processed: sent + failed + skipped, sent, failed, skipped };
  };

  const withLock = async <T>(wait: boolean, run: () => Promise<T>): Promise<T | typeof OPENED> => {
    if (locks !== undefined) {
      if (!wait) {
        const result = (await locks.request(lockName, { ifAvailable: true }, async (lock) => {
          if (lock === null || lock === undefined) return OPENED;
          return run();
        })) as T | typeof OPENED;
        return result;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, runtime.lockWaitMs);
      try {
        const result = (await locks.request(
          lockName,
          { ifAvailable: false, signal: controller.signal },
          async (lock) => {
            if (lock === null || lock === undefined) return OPENED;
            return run();
          },
        )) as T | typeof OPENED;
        return result;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return OPENED;
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }

    if (runtime.store.acquireClaim !== undefined) {
      const owner = newId();
      let acquired = await runtime.store.acquireClaim(owner, runtime.now(), ttlMs);
      if (!acquired && wait) {
        const attempts = Math.max(1, Math.ceil(runtime.lockWaitMs / lockRetryMs));
        for (let index = 0; index < attempts && !acquired; index += 1) {
          await sleep(lockRetryMs);
          acquired = await runtime.store.acquireClaim(owner, runtime.now(), ttlMs);
        }
      }
      if (!acquired) return OPENED;
      const heartbeat =
        runtime.store.renewClaim === undefined
          ? undefined
          : setInterval(() => {
              void runtime.store.renewClaim?.(owner, runtime.now(), ttlMs);
            }, heartbeatMs);
      try {
        return await run();
      } finally {
        if (heartbeat !== undefined) clearInterval(heartbeat);
        await runtime.store.releaseClaim?.(owner);
      }
    }

    return run();
  };

  const queue: OfflineQueue = {
    async enqueue(input) {
      const filtered = filterHeaders(input.headers, runtime.blockedHeaders, [
        'x-request-id',
        'idempotency-key',
        runtime.idempotencyHeader,
      ]);
      const requestId =
        input.requestId !== undefined && REQUEST_ID_PATTERN.test(input.requestId)
          ? input.requestId
          : runtime.requestIdFactory(0);
      const idempotencyKey =
        input.idempotencyKey !== undefined && input.idempotencyKey !== ''
          ? input.idempotencyKey
          : requestId;
      const scope = input.scope ?? runtime.scope;
      if (input.scope !== undefined && runtime.scope !== '' && input.scope !== runtime.scope) {
        throw new RangeError('offline: scope записи не совпадает с scope очереди');
      }
      const dedupeKey = JSON.stringify([scope, input.method, input.url, idempotencyKey]);
      const record = await runtime.store.add({
        id: newId(),
        method: input.method,
        url: input.url,
        headers: filtered.stored,
        body: input.body ?? '',
        requestId,
        idempotencyKey,
        dedupeKey,
        needsAuth: filtered.blocked.length > 0,
        enqueuedAt: runtime.now(),
        scope,
      });
      return record;
    },

    async get(id) {
      const record = await runtime.store.get(id);
      return record?.scope === runtime.scope ? record : undefined;
    },

    async list(listOptions = {}) {
      const all = await runtime.store.listAll();
      return all.filter(
        (record) =>
          record.scope === runtime.scope &&
          (listOptions.status === undefined ||
            listOptions.status === 'all' ||
            record.status === listOptions.status),
      );
    },

    async clear(scope) {
      if (scope !== undefined && scope !== runtime.scope) {
        throw new RangeError('offline: clear другого scope запрещён');
      }
      return runtime.store.clear(runtime.scope);
    },

    async discard(id) {
      const record = await runtime.store.get(id);
      if (record?.scope !== runtime.scope) return;
      await runtime.store.discard(id);
    },

    async replay(replayOptions = {}) {
      try {
        const continueOnFailures = replayOptions.continueOnFailures ?? runtime.continueOnFailures;
        const result = await withLock(false, () => runReplay(continueOnFailures));
        if (result === OPENED) return await lockedResult(replayOptions);
        return result;
      } catch (error) {
        options.onError?.(error);
        const pending = await runtime.store.countPending(runtime.scope).catch(() => 0);
        return { processed: pending, sent: 0, failed: 0, skipped: pending };
      }
    },

    async retry(id, retryOptions = {}) {
      const result = await withLock(true, async () => {
        const record = await runtime.store.get(id);
        const scoped = record?.scope === runtime.scope ? record : undefined;
        if (scoped === undefined) {
          throw new RangeError(`offline: запись ${id} не найдена в текущем scope`);
        }
        if (scoped.status === 'sent') return scoped;

        // Свежие заголовки используются только для этой попытки и не сохраняются.
        let merged = mergeHeaders(scoped.headers, retryOptions.headers);
        if (scoped.needsAuth && runtime.authHeaders !== undefined) {
          merged = mergeHeaders(merged, await runtime.authHeaders());
        }
        const updated = await attempt(
          { ...scoped, attempts: 0, nextAttemptAt: 0, status: 'pending' },
          merged,
          runtime,
        );
        const next: OfflineMutationRecord = {
          ...updated,
          needsAuth: updated.status === 'sent' ? false : scoped.needsAuth,
        };
        await runtime.store.put(next);
        return next;
      });
      if (result === OPENED) {
        throw new Error('offline: очередь занята, повторите позже');
      }
      return result;
    },
  };

  return queue;
}

function defaultLocks(): LockManagerLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const candidate = (navigator as unknown as { locks?: LockManagerLike }).locks;
  return candidate;
}

export interface OpenOfflineQueueOptions extends Omit<OfflineQueueRuntimeOptions, 'store'> {
  readonly dbName?: string;
  readonly factory?: IDBFactory;
}

/** null — IndexedDB недоступна (private mode/старый браузер/ошибка): уровень А. */
export async function openOfflineQueue(
  options: OpenOfflineQueueOptions,
): Promise<OfflineQueue | null> {
  const factory = options.factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB);
  try {
    const store = await openIndexedDbOfflineStore(factory, options.dbName);
    if (store === null) return null;
    if (typeof navigator !== 'undefined') {
      const storage = (navigator as unknown as { storage?: { persist?: () => Promise<boolean> } })
        .storage;
      if (typeof storage?.persist === 'function') {
        void storage.persist().catch(() => undefined);
      }
    }
    return createOfflineQueue({ ...options, store });
  } catch (error) {
    options.onError?.(error);
    return null;
  }
}
