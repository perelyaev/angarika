/* eslint-disable @typescript-eslint/no-deprecated -- тесты внутренних helper'ов очереди */
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { REQUEST_ID_PATTERN as CORE_REQUEST_ID_PATTERN } from '@angarika/core';
import { REQUEST_ID_PATTERN, classifyResponse, parseRetryAfter } from './contract.js';
import { createOfflineQueue, openOfflineQueue, type LockManagerLike } from './queue.js';
import { createMemoryOfflineStore, openIndexedDbOfflineStore } from './store.js';

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit;
}

function response(status: number, body = '', headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

function requestUrl(url: RequestInfo | URL): string {
  if (typeof url === 'string') return url;
  return url instanceof URL ? url.href : url.url;
}

describe('offline contract', () => {
  it('маска requestId совпадает с ядром', () => {
    expect(REQUEST_ID_PATTERN.source).toBe(CORE_REQUEST_ID_PATTERN.source);
    expect(REQUEST_ID_PATTERN.flags).toBe(CORE_REQUEST_ID_PATTERN.flags);
  });

  it('deny-list сравнивает заголовки без учёта регистра и помечает needsAuth', async () => {
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      blockedHeaders: ['X-Api-Key'],
      fetch: () => Promise.resolve(response(200)),
      now: () => 1_000,
    });

    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/bookings',
      headers: {
        Authorization: 'Bearer secret',
        'x-api-key': 'k',
        'X-Custom': 'ok',
      },
      body: '{"a":1}',
    });

    expect(record.needsAuth).toBe(true);
    expect(record.headers).toEqual({ 'X-Custom': 'ok' });
    expect(record.headers).not.toHaveProperty('Authorization');
    expect(record.requestId).toMatch(REQUEST_ID_PATTERN);
    expect(record.idempotencyKey).toBe(record.requestId);

    const skipped = await queue.replay();
    expect(skipped).toEqual({ processed: 1, sent: 0, failed: 0, skipped: 1 });
  });

  it('retry(id, {headers}) отправляет свежий токен, но не сохраняет его', async () => {
    const store = createMemoryOfflineStore();
    const calls: FetchCall[] = [];
    const queue = createOfflineQueue({
      store,
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(response(200, '{"ok":true}'));
      },
      now: () => 2_000,
    });
    const record = await queue.enqueue({
      method: 'PATCH',
      url: '/api/bookings/1',
      headers: { Authorization: 'Bearer old' },
      body: '{"x":1}',
      idempotencyKey: 'booking-1',
    });
    expect(record.needsAuth).toBe(true);

    const updated = await queue.retry(record.id, {
      headers: { authorization: 'Bearer fresh' },
    });

    expect(updated.status).toBe('sent');
    expect(updated.needsAuth).toBe(false);
    expect(updated.headers).not.toHaveProperty('Authorization');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer fresh' });
    expect(calls[0]?.init.headers).toMatchObject({
      'x-request-id': record.requestId,
    });
  });

  it('idempotencyKey: клиентский дедуп и заголовок Idempotency-Key', async () => {
    const calls: FetchCall[] = [];
    const store = createMemoryOfflineStore();
    let ifAvailable: boolean | undefined;
    const locks: LockManagerLike = {
      request: (_name, options, callback) => {
        ifAvailable = options.ifAvailable;
        return Promise.resolve(callback({}));
      },
    };
    const queue = createOfflineQueue({
      store,
      locks,
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(response(200, 'ok'));
      },
    });

    const first = await queue.enqueue({
      method: 'POST',
      url: '/api/bookings',
      body: '{}',
      idempotencyKey: 'same-key',
    });
    const duplicate = await queue.enqueue({
      method: 'POST',
      url: '/api/bookings',
      body: '{}',
      idempotencyKey: 'same-key',
    });
    const other = await queue.enqueue({
      method: 'POST',
      url: '/api/bookings/2',
      body: '{}',
      idempotencyKey: 'same-key',
    });

    expect(duplicate.id).toBe(first.id);
    expect(other.id).not.toBe(first.id);
    expect(await store.countPending()).toBe(2);

    await queue.replay();
    expect(calls).toHaveLength(2);
    expect(
      calls.some(
        (call) =>
          call.init.headers &&
          (call.init.headers as Record<string, string>)['idempotency-key'] === 'same-key',
      ),
    ).toBe(true);
    ifAvailable = undefined;
    await queue.retry(first.id, { headers: { authorization: 'Bearer x' } });
    expect(ifAvailable).toBe(false);
  });

  it('зарезервированные заголовки не сохраняются и не склеиваются', async () => {
    const calls: FetchCall[] = [];
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(response(200, 'ok'));
      },
    });
    const record = await queue.enqueue({
      method: 'PUT',
      url: '/api/x',
      headers: {
        'X-Request-Id': 'my-own-id-1',
        'Idempotency-Key': 'k-1',
        'X-Custom': 'ok',
      },
      body: '{}',
      idempotencyKey: 'k-1',
    });
    expect(record.headers).toEqual({ 'X-Custom': 'ok' });

    await queue.replay();
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['x-request-id']).toBe(record.requestId);
    expect(headers['idempotency-key']).toBe('k-1');
    expect(Object.keys(headers).filter((key) => key.toLowerCase() === 'x-request-id')).toHaveLength(
      1,
    );
    expect(
      Object.keys(headers).filter((key) => key.toLowerCase() === 'idempotency-key'),
    ).toHaveLength(1);
  });

  it('redirect: manual и 3xx → failed redirect, не sent', async () => {
    const calls: FetchCall[] = [];
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(new Response(null, { status: 302 }));
      },
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{}',
    });
    await queue.replay();
    expect(calls[0]?.init.redirect).toBe('manual');
    await expect(queue.get(record.id)).resolves.toMatchObject({
      status: 'failed',
      reason: 'redirect',
      statusCode: 302,
      attempts: 1,
    });
    expect(classifyResponse(0)).toMatchObject({ reason: 'unauthorized', retry: false });
    expect(classifyResponse(302)).toMatchObject({ reason: 'redirect', retry: false });
  });

  it('Retry-After не срезается cap-ом собственного backoff', async () => {
    const queue = createOfflineQueue({
      store: createMemoryOfflineStore(),
      fetch: () => Promise.resolve(response(503, 'busy', { 'retry-after': '7200' })),
      now: () => 1_000,
      capDelayMs: 30_000,
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{}',
    });
    await queue.replay();
    await expect(queue.get(record.id)).resolves.toMatchObject({
      status: 'pending',
      nextAttemptAt: 1_000 + 7_200_000,
    });
  });

  it('барьер: первая непройденная запись останавливает следующие; continueOnFailures продолжает', async () => {
    const calls: string[] = [];
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      baseDelayMs: 60_000,
      capDelayMs: 60_000,
      fetch: (url) => {
        calls.push(requestUrl(url));
        return Promise.resolve(calls.length === 1 ? response(503, 'down') : response(200, 'ok'));
      },
    });
    await queue.enqueue({ method: 'POST', url: '/api/create', body: '{}' });
    await queue.enqueue({ method: 'POST', url: '/api/cancel', body: '{}' });

    const first = await queue.replay();
    expect(first).toMatchObject({ sent: 0, skipped: 2 });
    expect(calls).toEqual(['/api/create']);

    const continued = await queue.replay({ continueOnFailures: true });
    expect(continued).toMatchObject({ sent: 1 });
    expect(calls).toEqual(['/api/create', '/api/cancel']);
  });

  it('scope, list, clear и discard', async () => {
    const store = createMemoryOfflineStore();
    const userA = createOfflineQueue({
      store,
      scope: 'user-a',
      fetch: () => Promise.resolve(response(200)),
    });
    const userB = createOfflineQueue({
      store,
      scope: 'user-b',
      fetch: () => Promise.resolve(response(200)),
    });
    const a = await userA.enqueue({ method: 'POST', url: '/api/a', body: '{}' });
    await userB.enqueue({ method: 'POST', url: '/api/b', body: '{}' });

    expect(await userA.list()).toHaveLength(1);
    expect(await userA.list({ status: 'pending' })).toHaveLength(1);
    expect(await userB.list()).toHaveLength(1);

    await userA.replay();
    expect(await userA.list({ status: 'sent' })).toHaveLength(1);
    expect(await userB.list({ status: 'pending' })).toHaveLength(1);
    expect(await userB.clear()).toBe(1);
    expect(await userB.list()).toHaveLength(0);
    await userA.discard(a.id);
    await expect(userA.get(a.id)).resolves.toBeUndefined();
  });

  it('дедуп учитывает scope: одинаковый ключ у разных пользователей — разные записи', async () => {
    const store = createMemoryOfflineStore();
    const userA = createOfflineQueue({
      store,
      scope: 'user-a',
      fetch: () => Promise.resolve(response(200)),
    });
    const userB = createOfflineQueue({
      store,
      scope: 'user-b',
      fetch: () => Promise.resolve(response(200)),
    });
    const a = await userA.enqueue({
      method: 'POST',
      url: '/api/orders',
      body: '{"order":1}',
      idempotencyKey: 'order-1',
    });
    const b = await userB.enqueue({
      method: 'POST',
      url: '/api/orders',
      body: '{"order":1}',
      idempotencyKey: 'order-1',
    });

    expect(b.id).not.toBe(a.id);
    expect(b.scope).toBe('user-b');
    expect(await userB.list()).toHaveLength(1);
    await expect(userA.clear('user-b')).rejects.toBeInstanceOf(RangeError);
    await expect(
      userA.enqueue({
        method: 'POST',
        url: '/api/other',
        body: '{}',
        scope: 'user-b',
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(userB.retry(a.id)).rejects.toBeInstanceOf(RangeError);
    await expect(userB.get(a.id)).resolves.toBeUndefined();
    await userA.discard(a.id);
    await expect(userA.get(a.id)).resolves.toBeUndefined();
  });

  it('authHeaders подставляет свежий токен при отправке и не сохраняет его', async () => {
    const calls: FetchCall[] = [];
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(response(200, 'ok'));
      },
      authHeaders: () => Promise.resolve({ Authorization: 'Bearer fresh' }),
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      headers: { Authorization: 'Bearer old' },
      body: '{}',
    });
    expect(record.needsAuth).toBe(true);
    await queue.replay();
    await expect(queue.get(record.id)).resolves.toMatchObject({
      status: 'sent',
      needsAuth: false,
    });
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer fresh' });
    expect(record.headers).not.toHaveProperty('Authorization');
  });

  it('тот же ключ с другим телом — TypeError; тот же ключ и тело — та же запись', async () => {
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
    });
    const first = await queue.enqueue({
      method: 'PUT',
      url: '/api/x',
      body: '{"v":1}',
      idempotencyKey: 'same',
    });
    const same = await queue.enqueue({
      method: 'PUT',
      url: '/api/x',
      body: '{"v":1}',
      idempotencyKey: 'same',
    });
    expect(same.id).toBe(first.id);
    await expect(
      queue.enqueue({
        method: 'PUT',
        url: '/api/x',
        body: '{"v":2}',
        idempotencyKey: 'same',
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('после sent повтор с тем же ключом и телом возвращает sent-запись, а не TypeError', async () => {
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{"a":1}',
      idempotencyKey: 'sent-key',
    });
    await queue.replay();

    const repeated = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{"a":1}',
      idempotencyKey: 'sent-key',
    });

    expect(repeated.id).toBe(record.id);
    expect(repeated.status).toBe('sent');
  });

  it('retry использует authHeaders для needsAuth-записи', async () => {
    const calls: FetchCall[] = [];
    const queue = createOfflineQueue({
      store: createMemoryOfflineStore(),
      authHeaders: () => Promise.resolve({ authorization: 'Bearer fresh' }),
      fetch: (url, init) => {
        calls.push({ url: requestUrl(url), init: init ?? {} });
        return Promise.resolve(response(200, 'ok'));
      },
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      headers: { Authorization: 'Bearer old' },
      body: '{}',
    });
    expect(record.needsAuth).toBe(true);

    const updated = await queue.retry(record.id);

    expect(updated.status).toBe('sent');
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer fresh' });
    expect(record.headers).not.toHaveProperty('Authorization');
  });

  it('после sent тело очищается; TTL удаляет терминальные записи', async () => {
    let now = 1_000;
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
      now: () => now,
      retentionMs: 1_000,
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{"card":"4111"}',
    });
    await queue.replay();
    await expect(queue.get(record.id)).resolves.toMatchObject({
      status: 'sent',
      body: '',
    });

    now = 5_000;
    const later = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
      now: () => now,
      retentionMs: 1_000,
    });
    await later.replay();
    await expect(later.get(record.id)).resolves.toBeUndefined();
  });

  it('requestTimeoutMs: зависший fetch завершается network-ошибкой', async () => {
    const queue = createOfflineQueue({
      store: createMemoryOfflineStore(),
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
      requestTimeoutMs: 10,
      maxAttempts: 1,
    });
    const record = await queue.enqueue({ method: 'POST', url: '/api/x', body: '{}' });
    await queue.replay();
    await expect(queue.get(record.id)).resolves.toMatchObject({
      status: 'failed',
      reason: 'network',
    });
  });

  it('4xx → failed сразу с причиной и куском тела; 409 → conflict', async () => {
    const store = createMemoryOfflineStore();
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(409, '{"error":"stale"}')),
    });
    const record = await queue.enqueue({
      method: 'PUT',
      url: '/api/bookings/1',
      body: '{}',
    });

    await queue.replay();
    const failed = await queue.get(record.id);

    expect(failed).toMatchObject({
      status: 'failed',
      reason: 'conflict',
      statusCode: 409,
      attempts: 1,
      responseBody: '{"error":"stale"}',
    });
    expect(classifyResponse(401)).toMatchObject({ reason: 'unauthorized', retry: false });
    expect(classifyResponse(503)).toMatchObject({ retry: true });
  });

  it('network/5xx → backoff; Retry-After обеих форм; лимит → failed', async () => {
    expect(parseRetryAfter('120', 0)).toBe(120_000);
    expect(parseRetryAfter('Thu, 01 Jan 1970 00:01:00 GMT', 0)).toBe(60_000);
    expect(parseRetryAfter('garbage', 0)).toBeUndefined();

    const store = createMemoryOfflineStore();
    let now = 10_000;
    let status = 503;
    const queue = createOfflineQueue({
      store,
      fetch: () =>
        Promise.resolve(
          status === 503 ? response(503, 'down', { 'retry-after': '5' }) : response(200, 'ok'),
        ),
      now: () => now,
      random: () => 0,
      maxAttempts: 2,
    });
    const record = await queue.enqueue({
      method: 'POST',
      url: '/api/x',
      body: '{}',
    });

    await queue.replay();
    let current = await queue.get(record.id);
    expect(current).toMatchObject({
      status: 'pending',
      attempts: 1,
      nextAttemptAt: 15_000,
      reason: 'retry',
    });

    now = 15_000;
    status = 200;
    await queue.replay();
    current = await queue.get(record.id);
    expect(current).toMatchObject({ status: 'sent', attempts: 2 });

    const failing = createOfflineQueue({
      store: createMemoryOfflineStore(),
      fetch: () => Promise.reject(new Error('offline')),
      maxAttempts: 1,
    });
    const failedRecord = await failing.enqueue({
      method: 'DELETE',
      url: '/api/x',
    });
    await failing.replay();
    await expect(failing.get(failedRecord.id)).resolves.toMatchObject({
      status: 'failed',
      reason: 'network',
    });
  });
});

describe('offline concurrency and persistence', () => {
  it('второй replay не стартует, пока лок занят', async () => {
    let busy = false;
    const locks: LockManagerLike = {
      request(_name, _options, callback) {
        if (busy) return Promise.resolve(callback(null));
        busy = true;
        return Promise.resolve(callback({})).finally(() => {
          busy = false;
        });
      },
    };

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const store = createMemoryOfflineStore();
    const makeQueue = (): ReturnType<typeof createOfflineQueue> =>
      createOfflineQueue({
        store,
        locks,
        autoRetry: false,
        fetch: () => {
          calls += 1;
          return gate.then(() => response(200, 'ok'));
        },
      });
    const first = makeQueue();
    const second = makeQueue();
    const record = await first.enqueue({ method: 'POST', url: '/api/x', body: '{}' });

    const firstRun = first.replay();
    await Promise.resolve();
    const secondRun = await second.replay();
    expect(secondRun).toEqual({ processed: 1, sent: 0, failed: 0, skipped: 1 });
    expect(calls).toBe(1);

    release();
    await expect(firstRun).resolves.toMatchObject({ sent: 1 });
    await expect(first.get(record.id)).resolves.toMatchObject({ status: 'sent' });
  });

  it('занятый лок планирует повторную попытку', async () => {
    const locks: LockManagerLike = {
      request: (_name, _options, callback) => Promise.resolve(callback(null)),
    };
    const scheduled: number[] = [];
    const queue = createOfflineQueue({
      store: createMemoryOfflineStore(),
      locks,
      fetch: () => Promise.resolve(response(200)),
      schedule: (_callback, ms) => {
        scheduled.push(ms);
        return 0;
      },
    });
    await queue.enqueue({ method: 'POST', url: '/api/x', body: '{}' });
    await queue.replay();
    expect(scheduled).toEqual([2_000]);
  });

  it('IndexedDB: seq+insert в транзакции и сохранение между «рестартами»', async () => {
    const factory = new IDBFactory();
    const store = await openIndexedDbOfflineStore(factory, 'offline-test');
    expect(store).not.toBeNull();
    if (store === null) return;

    const calls: FetchCall[] = [];
    const makeQueue = (target: NonNullable<typeof store>): ReturnType<typeof createOfflineQueue> =>
      createOfflineQueue({
        store: target,
        fetch: (url, init) => {
          calls.push({ url: requestUrl(url), init: init ?? {} });
          return Promise.resolve(response(200, 'ok'));
        },
      });

    const first = makeQueue(store);
    const one = await first.enqueue({ method: 'POST', url: '/api/1', body: '{}' });
    const two = await first.enqueue({
      method: 'PUT',
      url: '/api/2',
      body: '{}',
      headers: { Authorization: 'x' },
    });
    expect([one.seq, two.seq]).toEqual([1, 2]);

    const reopened = await openIndexedDbOfflineStore(factory, 'offline-test');
    expect(reopened).not.toBeNull();
    if (reopened === null) return;
    const second = makeQueue(reopened);
    const pending = await reopened.listPending();
    expect(pending.map((item) => item.seq)).toEqual([1, 2]);

    const result = await second.replay();
    expect(result).toMatchObject({ sent: 1, skipped: 1 });
    expect(calls).toHaveLength(1);

    const three = await second.enqueue({ method: 'DELETE', url: '/api/3' });
    expect(three.seq).toBe(3);
    await expect(second.get(one.id)).resolves.toMatchObject({ status: 'sent' });
    const storedAuth = pending.find((item) => item.id === two.id);
    expect(storedAuth?.headers).not.toHaveProperty('Authorization');
  });

  it('IndexedDB: уникальный индекс дедупа не создаёт вторую запись', async () => {
    const factory = new IDBFactory();
    const store = await openIndexedDbOfflineStore(factory, 'offline-dedupe');
    expect(store).not.toBeNull();
    if (store === null) return;
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
    });

    const first = await queue.enqueue({
      method: 'PUT',
      url: '/api/x',
      body: '{}',
      idempotencyKey: 'k',
    });
    const second = await queue.enqueue({
      method: 'PUT',
      url: '/api/x',
      body: '{}',
      idempotencyKey: 'k',
    });
    expect(second.id).toBe(first.id);
    await expect(store.countPending()).resolves.toBe(1);
  });

  it('IndexedDB: legacy-записи 1.18.0 со старым ключом/без bodyHash подхватываются', async () => {
    const factory = new IDBFactory();
    const store = await openIndexedDbOfflineStore(factory, 'offline-legacy');
    expect(store).not.toBeNull();
    if (store === null) return;

    const legacy = {
      id: 'legacy-pending',
      seq: 100,
      method: 'POST' as const,
      url: '/api/legacy',
      headers: {},
      body: '{"a":1}',
      requestId: 'legacy-request-1',
      idempotencyKey: 'legacy-key',
      dedupeKey: 'POST /api/legacy legacy-key',
      scope: '',
      attempts: 0,
      status: 'pending' as const,
      reason: '',
      statusCode: 0,
      responseBody: '',
      needsAuth: false,
      nextAttemptAt: 0,
      enqueuedAt: 1,
    };
    await store.put(legacy);
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
      now: () => 2,
    });
    const repeat = await queue.enqueue({
      method: 'POST',
      url: '/api/legacy',
      body: '{"a":1}',
      idempotencyKey: 'legacy-key',
    });
    expect(repeat.id).toBe('legacy-pending');

    const legacySent = {
      ...legacy,
      id: 'legacy-sent',
      seq: 101,
      url: '/api/legacy-sent',
      body: '',
      requestId: 'legacy-request-2',
      idempotencyKey: 'legacy-sent-key',
      dedupeKey: 'POST /api/legacy-sent legacy-sent-key',
      status: 'sent' as const,
    };
    await store.put(legacySent);
    const sentRepeat = await queue.enqueue({
      method: 'POST',
      url: '/api/legacy-sent',
      body: '{"s":1}',
      idempotencyKey: 'legacy-sent-key',
    });
    expect(sentRepeat.id).toBe('legacy-sent');
    expect(sentRepeat.status).toBe('sent');
  });

  it('IndexedDB: legacy-запись чужого scope не угоняется; pending с пустым телом сверяется', async () => {
    const factory = new IDBFactory();
    const store = await openIndexedDbOfflineStore(factory, 'offline-legacy-scope');
    expect(store).not.toBeNull();
    if (store === null) return;

    const legacy = {
      id: 'legacy-shared',
      seq: 100,
      method: 'POST' as const,
      url: '/api/shared',
      headers: {},
      body: '{"a":1}',
      requestId: 'legacy-request-shared',
      idempotencyKey: 'legacy-key',
      dedupeKey: 'POST /api/shared legacy-key',
      scope: 'user-a',
      attempts: 0,
      status: 'pending' as const,
      reason: '',
      statusCode: 0,
      responseBody: '',
      needsAuth: false,
      nextAttemptAt: 0,
      enqueuedAt: 1,
    };
    await store.put(legacy);
    const userA = createOfflineQueue({
      store,
      scope: 'user-a',
      fetch: () => Promise.resolve(response(200)),
    });
    const userB = createOfflineQueue({
      store,
      scope: 'user-b',
      fetch: () => Promise.resolve(response(200)),
    });

    const b = await userB.enqueue({
      method: 'POST',
      url: '/api/shared',
      body: '{"owner":"B"}',
      idempotencyKey: 'legacy-key',
    });
    expect(b.id).not.toBe('legacy-shared');
    expect(b.scope).toBe('user-b');

    const a = await userA.enqueue({
      method: 'POST',
      url: '/api/shared',
      body: '{"a":1}',
      idempotencyKey: 'legacy-key',
    });
    expect(a.id).toBe('legacy-shared');
    expect((await store.get('legacy-shared'))?.dedupeKey).toBe(
      JSON.stringify(['user-a', 'POST', '/api/shared', 'legacy-key']),
    );

    const emptyLegacy = {
      ...legacy,
      id: 'legacy-empty',
      seq: 101,
      method: 'DELETE' as const,
      url: '/api/delete',
      body: '',
      requestId: 'legacy-request-empty',
      idempotencyKey: 'empty-key',
      dedupeKey: 'DELETE /api/delete empty-key',
    };
    await store.put(emptyLegacy);
    await expect(
      userA.enqueue({
        method: 'DELETE',
        url: '/api/delete',
        body: '{"x":1}',
        idempotencyKey: 'empty-key',
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('IndexedDB: legacy pending/failed с пустым телом получает bodyHash и после sent сверяет тело', async () => {
    const factory = new IDBFactory();
    const store = await openIndexedDbOfflineStore(factory, 'offline-legacy-empty');
    expect(store).not.toBeNull();
    if (store === null) return;
    const recordBase = {
      headers: {},
      body: '',
      requestId: 'legacy-empty-request',
      idempotencyKey: 'empty-key',
      scope: '',
      attempts: 0,
      reason: '',
      statusCode: 0,
      responseBody: '',
      needsAuth: false,
      nextAttemptAt: 0,
      enqueuedAt: 1,
    };
    await store.put({
      ...recordBase,
      id: 'legacy-empty-pending',
      seq: 100,
      method: 'DELETE',
      url: '/api/empty-pending',
      dedupeKey: 'DELETE /api/empty-pending empty-pending-key',
      requestId: 'legacy-empty-pending-request',
      idempotencyKey: 'empty-pending-key',
      status: 'pending',
    });
    await store.put({
      ...recordBase,
      id: 'legacy-empty-failed',
      seq: 101,
      method: 'DELETE',
      url: '/api/empty-failed',
      dedupeKey: 'DELETE /api/empty-failed empty-failed-key',
      requestId: 'legacy-empty-failed-request',
      idempotencyKey: 'empty-failed-key',
      status: 'failed',
    });
    const queue = createOfflineQueue({
      store,
      fetch: () => Promise.resolve(response(200)),
      now: () => 2,
    });

    const pending = await queue.enqueue({
      method: 'DELETE',
      url: '/api/empty-pending',
      body: '',
      idempotencyKey: 'empty-pending-key',
    });
    expect(pending.id).toBe('legacy-empty-pending');
    await queue.replay();
    expect((await store.get('legacy-empty-pending'))?.status).toBe('sent');
    await expect(
      queue.enqueue({
        method: 'DELETE',
        url: '/api/empty-pending',
        body: '{"different":1}',
        idempotencyKey: 'empty-pending-key',
      }),
    ).rejects.toBeInstanceOf(TypeError);

    const failed = await queue.enqueue({
      method: 'DELETE',
      url: '/api/empty-failed',
      body: '',
      idempotencyKey: 'empty-failed-key',
    });
    expect(failed.id).toBe('legacy-empty-failed');
    await queue.retry(failed.id);
    expect((await store.get('legacy-empty-failed'))?.status).toBe('sent');
    await expect(
      queue.enqueue({
        method: 'DELETE',
        url: '/api/empty-failed',
        body: '{"different":1}',
        idempotencyKey: 'empty-failed-key',
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('без IndexedDB очередь недоступна (уровень А, не падение)', async () => {
    await expect(openIndexedDbOfflineStore(undefined)).resolves.toBeNull();
    const broken = {
      open: () => {
        throw new Error('SecurityError');
      },
    } as unknown as IDBFactory;
    await expect(openOfflineQueue({ factory: broken })).resolves.toBeNull();
  });

  it('claim-fallback: второй replay не стартует при занятом claim', async () => {
    const store = createMemoryOfflineStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const startedGate = new Promise<void>((resolve) => {
      started = resolve;
    });
    let calls = 0;
    const makeQueue = (): ReturnType<typeof createOfflineQueue> =>
      createOfflineQueue({
        store,
        autoRetry: false,
        lockWaitMs: 50,
        lockRetryMs: 5,
        fetch: () => {
          calls += 1;
          started();
          return gate.then(() => response(200, 'ok'));
        },
      });
    const first = makeQueue();
    const second = makeQueue();
    const record = await first.enqueue({ method: 'POST', url: '/api/x', body: '{}' });

    const firstRun = first.replay();
    await startedGate;
    const secondRun = await second.replay();
    expect(secondRun).toMatchObject({ sent: 0, skipped: 1 });
    expect(calls).toBe(1);

    release();
    await expect(firstRun).resolves.toMatchObject({ sent: 1 });
    await expect(first.get(record.id)).resolves.toMatchObject({ status: 'sent' });
  });
});
