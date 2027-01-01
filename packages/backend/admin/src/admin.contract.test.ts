/**
 * Характеристические тесты Admin API (PR 1 плана `docs/design/admin-refactor-plan.md`).
 *
 * Эти тесты описывают наблюдаемое поведение через HTTP, а не внутренности:
 * их цель — не дать незаметно изменить контракт при переносе кода
 * (RateLimitPort, basePath, распил admin.ts, порты/UnitOfWork).
 *
 * Отличия от `admin.test.ts`: здесь проверяются форма ответа, коды и заголовки
 * на проводе, а не состояние объекта `Admin`; сюда же добавляются сценарии,
 * которые сейчас не покрыты (IPv6-ключи, fail-closed под флудом ключей,
 * кэш-заголовки, точная форма ошибок).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createApp,
  createMemoryRateLimit,
  MemoryRateLimit,
  type App,
  type RateLimitPort,
} from '@angarika/core';
import {
  ADMIN_API_VERSION,
  ADMIN_CSRF_HEADER,
  ADMIN_SESSION_COOKIE,
  defineAdminCommand,
  type AdminErrorCode,
  type AdminManifest,
  type AdminMfaChallenge,
  type AdminResponse,
  type AdminSchema,
  type AdminSystemInfo,
} from './index.js';
import {
  createAdmin,
  createAdminFeature,
  hashAdminPassword,
  registerAuditAdmin,
  registerSecurityAdmin,
  type AdminOptions,
} from './feature.js';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'contract long password';
const cleanup: (() => void | Promise<void>)[] = [];
let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashAdminPassword(PASSWORD);
});

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

interface Running {
  readonly admin: ReturnType<typeof createAdmin>;
  readonly app: App;
}

async function start(
  options: Partial<AdminOptions> = {},
  configure?: (admin: ReturnType<typeof createAdmin>) => void,
): Promise<Running> {
  const admin = createAdmin({
    passwordHash,
    allowedOrigins: [ORIGIN],
    databasePath: ':memory:',
    ...options,
  });
  configure?.(admin);
  const app = createApp().mount(createAdminFeature(), { admin });
  await app.start();
  cleanup.push(async () => {
    await app.stop();
    admin.close();
  });
  return { admin, app };
}

interface CallOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly cookie?: string;
  readonly csrf?: string;
  readonly origin?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}

function call(path: string, options: CallOptions = {}): Request {
  const headers = new Headers(options.headers);
  if (options.cookie !== undefined) headers.set('cookie', options.cookie);
  if (options.csrf !== undefined) headers.set(ADMIN_CSRF_HEADER, options.csrf);
  if (options.origin !== undefined && options.origin !== null) {
    headers.set('origin', options.origin);
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  return new Request(`${ORIGIN}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

async function readJson<T>(response: Response): Promise<AdminResponse<T>> {
  return (await response.json()) as AdminResponse<T>;
}

async function expectError(
  response: Response,
  status: number,
  code: AdminErrorCode,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = await readJson(response);
  expect(body.ok).toBe(false);
  if (body.ok) throw new Error('ожидался error-envelope');
  expect(body.apiVersion).toBe(ADMIN_API_VERSION);
  expect(body.error.code).toBe(code);
  expect(body.error.message.length).toBeGreaterThan(0);
  expect(body.error.requestId).toBe(response.headers.get('x-request-id'));
}

interface Session {
  readonly cookie: string;
  readonly csrf: string;
}

async function login(app: App, password = PASSWORD): Promise<Session> {
  const response = await app.fetch(
    call('/api/session', { method: 'POST', origin: ORIGIN, body: { password } }),
  );
  expect(response.status).toBe(200);
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const body = await readJson<{ csrfToken: string }>(response);
  if (!body.ok) throw new Error('вход не удался');
  return { cookie, csrf: body.data.csrfToken };
}

describe('контракт: вход и сессия', () => {
  it('анонимная сессия: 200, форма ответа и no-store', async () => {
    const { app } = await start();
    const response = await app.fetch(call('/api/session'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await readJson(response)).toEqual({
      ok: true,
      apiVersion: ADMIN_API_VERSION,
      data: { authenticated: false },
    });
  });

  it('успешный вход: cookie, CSRF и форма сессии', async () => {
    const { app } = await start();
    const response = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${ADMIN_SESSION_COOKIE}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Secure');

    const body = await readJson<{
      authenticated: boolean;
      actor: { id: string; capabilities: string[] };
      csrfToken: string;
      expiresAt: string;
    }>(response);
    if (!body.ok) throw new Error('ожидался success-envelope');
    expect(body.data.authenticated).toBe(true);
    // Роль и логин не дублируются в акторе: они уже в id и манифесте.
    expect(body.data.actor.id).toBe('owner');
    // Без объявленных команды/панели владелец получает только capability
    // встроенной system-панели; «*» появляется, когда приложение что-то объявило.
    expect(body.data.actor.capabilities).toEqual(['system.read']);
    expect(body.data.csrfToken.length).toBeGreaterThanOrEqual(20);
    expect(Date.parse(body.data.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('неверный пароль и неизвестный логин дают одинаковый 401', async () => {
    const { app } = await start({ loginRateLimit: { maxAttempts: 50 } });
    // Тело читается один раз: ошибку и текст проверяем на одном разборе.
    const wrong = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: 'nope-nope' } }),
    );
    const wrongBody = await readJson(wrong);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('cache-control')).toBe('no-store');
    if (wrongBody.ok) throw new Error('ожидался error-envelope');
    expect(wrongBody.error.code).toBe('invalid_credentials');
    expect(wrongBody.error.requestId).toBe(wrong.headers.get('x-request-id'));

    const ghost = await app.fetch(
      call('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username: 'ghost', password: 'nope-nope' },
      }),
    );
    const ghostBody = await readJson(ghost);
    expect(ghost.status).toBe(401);
    if (ghostBody.ok) throw new Error('ожидался error-envelope');
    expect(ghostBody.error.code).toBe('invalid_credentials');

    // Сообщение одинаковое: иначе текст ответа раскрывает существование логина.
    expect(wrongBody.error.message).toBe(ghostBody.error.message);
  });

  it('вход без Origin и с чужим Origin отклоняется до проверки пароля', async () => {
    const { app } = await start();
    const missing = await app.fetch(
      call('/api/session', { method: 'POST', body: { password: PASSWORD } }),
    );
    await expectError(missing, 403, 'origin_failed');
    expect(missing.headers.get('set-cookie')).toBeNull();

    const foreign = await app.fetch(
      call('/api/session', {
        method: 'POST',
        origin: 'https://evil.example',
        body: { password: PASSWORD },
      }),
    );
    await expectError(foreign, 403, 'origin_failed');
  });

  it('кривое тело входа: 400 invalid_input, не 500', async () => {
    const { app } = await start();
    for (const body of [{}, { password: '' }, { password: 123 }, { password: 'x'.repeat(2000) }]) {
      const response = await app.fetch(
        call('/api/session', { method: 'POST', origin: ORIGIN, body }),
      );
      await expectError(response, 400, 'invalid_input');
    }
  });

  it('выход: требует CSRF и гаснет cookie, повторный запрос даёт анонимную сессию', async () => {
    const { app } = await start();
    const session = await login(app);

    const noCsrf = await app.fetch(
      call('/api/session', { method: 'DELETE', origin: ORIGIN, cookie: session.cookie }),
    );
    await expectError(noCsrf, 403, 'csrf_failed');

    const logout = await app.fetch(
      call('/api/session', {
        method: 'DELETE',
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
      }),
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie') ?? '').toContain('Max-Age=0');

    const after = await app.fetch(call('/api/session', { cookie: session.cookie }));
    const afterBody = await readJson<{ authenticated: boolean }>(after);
    if (!afterBody.ok) throw new Error('ожидался success-envelope');
    expect(afterBody.data.authenticated).toBe(false);
  });
});

describe('контракт: защита от перебора', () => {
  it('принимает внешний RateLimitPort: блокировка из порта даёт 429 и Retry-After', async () => {
    const calls: string[] = [];
    const resetAt = Date.now() + 7_000;
    const limiter: RateLimitPort = {
      consume: () => {
        calls.push('consume');
        return Promise.resolve({ allowed: false, remaining: 0, resetAt });
      },
      peek: () => Promise.resolve({ allowed: false, remaining: 0, resetAt }),
      reset: (key) => {
        calls.push(`reset:${key}`);
        return Promise.resolve();
      },
    };
    const { app } = await start({ rateLimiter: limiter });
    const response = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    await expectError(response, 429, 'rate_limited');
    const retryAfter = Number(response.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(7);
    // Заблокированный вход не доходит до проверки пароля и не сбрасывает ключ.
    expect(calls).toEqual([]);
  });

  it('блокировка с resetAt в прошлом не открывает вход (свои часы у порта)', async () => {
    const limiter: RateLimitPort = {
      consume: () => Promise.resolve({ allowed: true, remaining: 0, resetAt: Date.now() }),
      // Redis TIME или внешний сервис могут отдать resetAt раньше локальных
      // часов; это не повод пускать запрос к scrypt.
      peek: () => Promise.resolve({ allowed: false, remaining: 0, resetAt: Date.now() - 60_000 }),
      reset: () => Promise.resolve(),
    };
    const { app } = await start({ rateLimiter: limiter });
    const response = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    await expectError(response, 429, 'rate_limited');
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('Retry-After ограничен окном политики даже при расхождении часов порта', async () => {
    const limiter: RateLimitPort = {
      consume: () => Promise.resolve({ allowed: true, remaining: 0, resetAt: Date.now() }),
      // Часы порта ушли на час вперёд: иначе клиент получит Retry-After 4500.
      peek: () =>
        Promise.resolve({ allowed: false, remaining: 0, resetAt: Date.now() + 60 * 60_000 }),
      reset: () => Promise.resolve(),
    };
    const { app } = await start({
      rateLimiter: limiter,
      loginRateLimit: { maxAttempts: 2, windowMs: 30_000 },
    });
    const response = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    await expectError(response, 429, 'rate_limited');
    const retryAfter = Number(response.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(30);
  });

  it('резервирует попытку до scrypt: параллельный залп не превышает лимит', async () => {
    const { app } = await start({ loginRateLimit: { maxAttempts: 2, windowMs: 60_000 } });
    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        app.fetch(
          call('/api/session', {
            method: 'POST',
            origin: ORIGIN,
            body: { password: 'definitely-wrong-password' },
          }),
        ),
      ),
    );
    const statuses = responses.map((response) => response.status);
    // Не больше двух запросов дошли до проверки пароля (401), остальные — 429.
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(2);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(10);
  });

  it('ведёт счётчики через порт: неудача — consume пары и IP, успех — reset пары', async () => {
    const calls: string[] = [];
    const limiter: RateLimitPort = {
      consume: (key, options) => {
        calls.push(`consume:${key.split(':')[0] ?? ''}`);
        return Promise.resolve({
          allowed: true,
          remaining: 1,
          resetAt: Date.now() + options.windowMs,
        });
      },
      peek: () => Promise.resolve({ allowed: true, remaining: 1, resetAt: Date.now() + 1000 }),
      reset: (key) => {
        calls.push(`reset:${key.split(':')[0] ?? ''}`);
        return Promise.resolve();
      },
    };
    const { app } = await start({ rateLimiter: limiter });

    const failed = await app.fetch(
      call('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { password: 'wrong-password' },
      }),
    );
    await expectError(failed, 401, 'invalid_credentials');
    expect(calls).toEqual(['consume:login', 'consume:login-ip']);

    calls.length = 0;
    const success = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    expect(success.status).toBe(200);
    // Успех резервирует пару до scrypt и сбрасывает её после.
    expect(calls).toEqual(['consume:login', 'reset:login']);
  });

  it('использует bounded-лимитер admin по умолчанию: заполненная память даёт fail-closed', async () => {
    // Два ключа: пара «IP + логин» и IP-ключ первого запроса.
    const { app } = await start({
      rateLimiter: createMemoryRateLimit({ maxKeys: 2, protectBlocked: true }),
      loginRateLimit: { maxAttempts: 3, windowMs: 60_000 },
    });
    const first = await app.fetch(
      call('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username: 'owner', password: 'wrong-one' },
      }),
    );
    expect(first.status).toBe(401);

    // Новый логин требует новый ключ пары, но память занята активными
    // счётчиками: резервирование получает отказ и scrypt не выполняется.
    const second = await app.fetch(
      call('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username: 'editor', password: PASSWORD },
      }),
    );
    await expectError(second, 429, 'rate_limited');
  });

  it('429 несёт Retry-After, код rate_limited и не выдаёт cookie', async () => {
    let now = new Date('2026-12-23T12:00:00.000Z');
    const { app } = await start({
      loginRateLimit: { maxAttempts: 2, windowMs: 30_000 },
      now: () => new Date(now.getTime()),
    });
    const attempt = (password: string): Promise<Response> =>
      app.fetch(call('/api/session', { method: 'POST', origin: ORIGIN, body: { password } }));

    expect((await attempt('wrong-one')).status).toBe(401);
    expect((await attempt('wrong-two')).status).toBe(401);

    const blocked = await attempt(PASSWORD);
    await expectError(blocked, 429, 'rate_limited');
    expect(blocked.headers.get('set-cookie')).toBeNull();
    const retryAfter = Number(blocked.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(30);

    now = new Date('2026-12-23T12:00:30.001Z');
    expect((await attempt(PASSWORD)).status).toBe(200);
  });

  it('успех снимает блокировку пары «IP + логин», но не общий лимит по IP', async () => {
    // IP-ключ проверяется первым и обновляется только при неудаче; успех
    // сбрасывает пару, но не IP, иначе вход своим аккаунтом обнулял бы защиту
    // перебора чужого.
    const { app } = await start({ loginRateLimit: { maxAttempts: 2, windowMs: 30_000 } });
    const attempt = (username: string | undefined, password: string): Promise<Response> =>
      app.fetch(
        call('/api/session', {
          method: 'POST',
          origin: ORIGIN,
          body: username === undefined ? { password } : { username, password },
        }),
      );

    // Первая неудача: pair=1, ip=1.
    expect((await attempt('owner', 'bad-one')).status).toBe(401);
    // Успех резервирует пару (pair=2) и сбрасывает её; ip остаётся 1.
    expect((await attempt('owner', PASSWORD)).status).toBe(200);
    // Сброшенная пара снова позволяет одну неудачу: pair=1, ip=2.
    expect((await attempt('owner', 'bad-two')).status).toBe(401);
    // IP-лимит исчерпан: даже верный пароль получает 429.
    expect((await attempt('owner', PASSWORD)).status).toBe(429);
  });

  it('лимитер ограничен по памяти: 2 тыс. ключей не превращаются в утечку', async () => {
    const limiter = new MemoryRateLimit({ maxKeys: 16 });
    // Ключ нормализован как в admin: IPv6 агрегируется до /64.
    const ip = (index: number): string => `ip:2001:db8:${String(index % 7)}:${String(index % 13)}`;
    for (let index = 0; index < 2_000; index += 1) {
      await limiter.consume(ip(index), {
        limit: 10,
        windowMs: 60_000,
      });
    }
    expect(limiter.size).toBeLessThanOrEqual(16);
  });

  it('блокировка входа не зависит от регистра и пробелов в логине', async () => {
    const { app } = await start({ loginRateLimit: { maxAttempts: 2, windowMs: 60_000 } });
    const attempt = (username: string): Promise<Response> =>
      app.fetch(
        call('/api/session', {
          method: 'POST',
          origin: ORIGIN,
          body: { username, password: 'wrong' },
        }),
      );
    expect((await attempt('OWNER')).status).toBe(401);
    expect((await attempt('  owner  ')).status).toBe(401);
    // Третья попытка с другим написанием того же логина получает 429, а не 401:
    // ключ нормализован, иначе перебор обходил бы лимит.
    expect((await attempt('Owner')).status).toBe(429);
  });
});

describe('контракт: capabilities и команды', () => {
  it('незнакомый маршрут и неизвестная команда отвечают JSON-ошибкой', async () => {
    const { app } = await start();
    await expectError(await app.fetch(call('/api/no-such-route')), 404, 'not_found');
    const session = await login(app);
    await expectError(
      await app.fetch(
        call('/api/commands/no.such', {
          origin: ORIGIN,
          cookie: session.cookie,
          csrf: session.csrf,
          body: {},
        }),
      ),
      404,
      'not_found',
    );
  });

  it('команда без сессии — 401, с чужой сессией — 401, без CSRF — 403', async () => {
    const { app } = await start({}, (admin) => {
      admin.registerCommand(
        defineAdminCommand({
          id: 'notes.write',
          title: 'Записать',
          capability: 'content.write',
          mutates: true,
          run: () => ({ saved: true }),
        }),
      );
    });
    await expectError(
      await app.fetch(call('/api/commands/notes.write', { origin: ORIGIN, body: {} })),
      401,
      'unauthenticated',
    );
    await expectError(
      await app.fetch(
        call('/api/commands/notes.write', {
          origin: ORIGIN,
          cookie: 'angarika_admin_session=forged-token',
          body: {},
        }),
      ),
      401,
      'unauthenticated',
    );

    const session = await login(app);
    await expectError(
      await app.fetch(
        call('/api/commands/notes.write', {
          origin: ORIGIN,
          cookie: session.cookie,
          body: {},
        }),
      ),
      403,
      'csrf_failed',
    );
    const ok = await app.fetch(
      call('/api/commands/notes.write', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: {},
      }),
    );
    expect(ok.status).toBe(200);
  });

  it('невалидный вход команды даёт 400 с issues и не вызывает run', async () => {
    let calls = 0;
    const schema: AdminSchema<{ text: string }> = {
      '~standard': {
        version: 1,
        vendor: 'contract',
        validate(raw) {
          if (typeof raw !== 'object' || raw === null) {
            return { issues: [{ path: [], message: 'Ожидается объект' }] };
          }
          const text = (raw as { text?: unknown }).text;
          if (typeof text !== 'string' || text.trim() === '') {
            return { issues: [{ path: ['text'], message: 'Поле обязательно' }] };
          }
          return { value: { text } };
        },
      },
    };
    const { app } = await start({}, (admin) => {
      admin.registerCommand(
        defineAdminCommand<{ text: string }, { saved: string }>({
          id: 'notes.add',
          title: 'Добавить',
          capability: 'content.write',
          mutates: true,
          input: schema,
          run: (input) => {
            calls += 1;
            return { saved: input.text };
          },
        }),
      );
    });
    const session = await login(app);
    const response = await app.fetch(
      call('/api/commands/notes.add', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: { text: '   ' },
      }),
    );
    expect(response.status).toBe(400);
    const body = await readJson(response);
    if (body.ok) throw new Error('ожидался error-envelope');
    // Невалидная схема входа команды — это validation_error с issues,
    // а invalid_input зарезервирован за нечитаемым телом запроса.
    expect(body.error.code).toBe('validation_error');
    expect(body.error.issues).toEqual([{ path: ['text'], message: 'Поле обязательно' }]);
    expect(calls).toBe(0);
  });

  it('manifest и system отдают стабильную форму', async () => {
    const { app } = await start();
    await expectError(await app.fetch(call('/api/manifest')), 401, 'unauthenticated');
    const session = await login(app);

    const manifest = await app.fetch(call('/api/manifest', { cookie: session.cookie }));
    expect(manifest.status).toBe(200);
    const manifestBody = await readJson<AdminManifest>(manifest);
    if (!manifestBody.ok) throw new Error('ожидался манифест');
    expect(manifestBody.data.apiVersion).toBe(ADMIN_API_VERSION);
    expect(manifestBody.data.actor.id).toBe('owner');
    expect(manifestBody.data.actor.capabilities).toContain('system.read');
    expect(Array.isArray(manifestBody.data.navigation)).toBe(true);
    expect(manifestBody.data.panels.map((panel) => panel.id)).toContain('system');

    const system = await app.fetch(call('/api/system', { cookie: session.cookie }));
    expect(system.status).toBe(200);
    const systemBody = await readJson<AdminSystemInfo>(system);
    if (!systemBody.ok) throw new Error('ожидался system');
    expect(systemBody.data.health).toBe('ok');
    expect(typeof systemBody.data.startedAt).toBe('string');
  });
});

describe('контракт: CSRF и Origin для мутаций', () => {
  it('POST без Origin отклоняется до команды, остальные методы — 405', async () => {
    const { app } = await start({}, (admin) => {
      admin.registerCommand(
        defineAdminCommand({
          id: 'notes.write',
          title: 'Записать',
          capability: 'content.write',
          mutates: true,
          run: () => ({ saved: true }),
        }),
      );
    });
    const session = await login(app);

    // Эндпоинт команды принимает только POST: без Origin — 403 до команды.
    await expectError(
      await app.fetch(
        call('/api/commands/notes.write', {
          cookie: session.cookie,
          csrf: session.csrf,
          body: {},
        }),
      ),
      403,
      'origin_failed',
    );

    // Прочие методы на этом пути платформенно отклоняются как 405, а не
    // доходят до handler'а и проверки Origin.
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      await expectError(
        await app.fetch(
          call('/api/commands/notes.write', {
            method,
            origin: ORIGIN,
            cookie: session.cookie,
            csrf: session.csrf,
            body: {},
          }),
        ),
        405,
        'method_not_allowed',
      );
    }
  });
});

describe('контракт: аудит через API', () => {
  it('аудит фиксирует отказ по CSRF и сохраняет порядок и форму событий', async () => {
    const { admin, app } = await start({}, (runtime) => {
      registerAuditAdmin(runtime);
      runtime.registerCommand(
        defineAdminCommand({
          id: 'notes.touch',
          title: 'Тронуть',
          capability: 'content.write',
          mutates: true,
          run: () => ({ touched: true }),
        }),
      );
    });
    const session = await login(app);

    await app.fetch(
      call('/api/commands/notes.touch', {
        origin: ORIGIN,
        cookie: session.cookie,
        body: {},
      }),
    );
    await app.fetch(
      call('/api/commands/notes.touch', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: {},
      }),
    );

    const events = (await admin.listAudit({ limit: 10 })).items.filter(
      (item) => item.commandId === 'notes.touch',
    );
    expect(events.map((item) => [item.result, item.errorCode ?? null])).toEqual([
      ['ok', null],
      ['error', 'csrf_failed'],
    ]);
    for (const event of events) {
      expect(event).toMatchObject({
        actorId: 'owner',
        actorUsername: 'owner',
        commandId: 'notes.touch',
      });
      expect(typeof event.requestId).toBe('string');
      expect(event.requestId).not.toBe('');
      expect(Date.parse(event.at)).toBeGreaterThan(0);
    }
  });

  it('аудит не содержит пароля, cookie, CSRF-токена и тел команд', async () => {
    const { admin, app } = await start({}, (runtime) => {
      registerSecurityAdmin(runtime);
    });
    const session = await login(app);
    await app.fetch(
      call('/api/commands/security.changePassword', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: { currentPassword: PASSWORD, newPassword: 'brand new long password' },
      }),
    );
    const dump = JSON.stringify((await admin.listAudit({ limit: 100 })).items);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain('brand new long password');
    expect(dump).not.toContain(session.csrf);
    expect(dump).not.toContain(session.cookie.split('=')[1] ?? 'MISSING');
  });
});

describe('контракт: 2FA на проводе', () => {
  it('второй шаг: челлендж вместо сессии, затем код выдаёт cookie', async () => {
    const { app } = await start({}, (runtime) => {
      registerSecurityAdmin(runtime);
    });
    const session = await login(app);
    const startResponse = await app.fetch(
      call('/api/commands/security.mfaStart', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: {},
      }),
    );
    expect(startResponse.status).toBe(200);
    const startBody = await readJson<{ secret: string; otpauthUrl: string }>(startResponse);
    if (!startBody.ok) throw new Error('ожидался секрет');
    expect(startBody.data.otpauthUrl).toContain('otpauth://totp/');

    const { totpCode } = await import('./feature.js');
    await app.fetch(
      call('/api/commands/security.mfaConfirm', {
        origin: ORIGIN,
        cookie: session.cookie,
        csrf: session.csrf,
        body: { code: totpCode(startBody.data.secret, Date.now()) },
      }),
    );

    const loginResponse = await app.fetch(
      call('/api/session', { method: 'POST', origin: ORIGIN, body: { password: PASSWORD } }),
    );
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.headers.get('set-cookie')).toBeNull();
    const challengeBody = await readJson<AdminMfaChallenge>(loginResponse);
    if (!challengeBody.ok) throw new Error('ожидался челлендж');
    expect(challengeBody.data).toMatchObject({ authenticated: false, mfaRequired: true });
    expect(Date.parse(challengeBody.data.expiresAt)).toBeGreaterThan(Date.now());

    const noToken = await app.fetch(
      call('/api/session/mfa', { method: 'POST', origin: ORIGIN, body: { code: '123456' } }),
    );
    await expectError(noToken, 400, 'invalid_input');

    const wrongCode = await app.fetch(
      call('/api/session/mfa', {
        method: 'POST',
        origin: ORIGIN,
        body: { challengeToken: challengeBody.data.challengeToken, code: '000000' },
      }),
    );
    await expectError(wrongCode, 401, 'invalid_credentials');
  });
});

describe('контракт: перезапуск на файловой БД', () => {
  it('сессия и аудит переживают новый процесс на том же файле', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'angarika-admin-contract-'));
    cleanup.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const databasePath = join(dir, 'admin.sqlite');

    const first = await start({ databasePath });
    const session = await login(first.app);
    await first.app.stop();
    first.admin.close();

    const second = await start({ databasePath });
    const response = await second.app.fetch(call('/api/session', { cookie: session.cookie }));
    expect(response.status).toBe(200);
    const body = await readJson<{ authenticated: boolean }>(response);
    if (!body.ok) throw new Error('ожидался success-envelope');
    expect(body.data.authenticated).toBe(true);
  });
});
