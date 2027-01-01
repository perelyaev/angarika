import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '@angarika/core';

import { ADMIN_API_VERSION, type AdminResponse } from './index.js';
import {
  createAdmin,
  createAdminFeature,
  hashAdminPassword,
  type AdminFeatureOptions,
} from './feature.js';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'base path long password';
const cleanup: (() => void | Promise<void>)[] = [];
let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashAdminPassword(PASSWORD);
});

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

async function start(options: AdminFeatureOptions = {}): Promise<App> {
  const admin = createAdmin({
    passwordHash,
    allowedOrigins: [ORIGIN],
    databasePath: ':memory:',
  });
  const app = createApp()
    .mount(createAdminFeature(options), { admin })
    // Маршрут приложения на том же префиксе, который admin мог бы перехватить.
    .get('/api/app', () => 'app-ok');
  cleanup.push(async () => {
    await app.stop();
    admin.close();
  });
  await app.start();
  return app;
}

function get(app: App, path: string, method = 'GET'): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: method === 'GET' ? {} : { origin: ORIGIN, 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: '{}' }),
    }),
  );
}

async function body<T>(response: Response): Promise<AdminResponse<T>> {
  return (await response.json()) as AdminResponse<T>;
}

describe('Admin API basePath', () => {
  it('по умолчанию остаётся /api и JSON-404 для неизвестных admin-маршрутов', async () => {
    const app = await start();
    const session = await get(app, '/api/session');
    expect(session.status).toBe(200);

    const unknown = await get(app, '/api/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('content-type')).toContain('application/json');
    const payload = await body(unknown);
    expect(payload.ok).toBe(false);
    if (payload.ok) throw new Error('ожидался error-envelope');
    expect(payload.error.code).toBe('not_found');
    expect(payload.apiVersion).toBe(ADMIN_API_VERSION);
  });

  it('явный basePath переносит API и не перехватывает /api приложения', async () => {
    const app = await start({ basePath: '/admin/api' });

    const session = await get(app, '/admin/api/session');
    expect(session.status).toBe(200);
    expect(session.headers.get('cache-control')).toBe('no-store');

    // Чужой (старый) префикс больше не обслуживается админкой: приложение
    // получает свои маршруты, а не JSON-ошибку admin.
    const appRoute = await get(app, '/api/app');
    expect(appRoute.status).toBe(200);
    expect(JSON.parse(await appRoute.text())).toBe('app-ok');
    const oldSession = await get(app, '/api/session');
    expect(oldSession.status).toBe(404);

    // JSON-404 остаётся, но под самим префиксом.
    const unknown = await get(app, '/admin/api/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('content-type')).toContain('application/json');
    const payload = await body(unknown);
    if (payload.ok) throw new Error('ожидался error-envelope');
    expect(payload.error.code).toBe('not_found');
  });

  it('логин и CSRF-защита работают под явным basePath', async () => {
    const app = await start({ basePath: '/admin/api' });
    const login = await get(app, '/admin/api/session', 'POST');
    // Пустое тело — invalid_input, значит маршрут дошёл до handler'а.
    expect(login.status).toBe(400);
    const payload = await body(login);
    if (payload.ok) throw new Error('ожидался error-envelope');
    expect(payload.error.code).toBe('invalid_input');

    const withBody = await app.fetch(
      new Request(`${ORIGIN}/admin/api/session`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ password: PASSWORD }),
      }),
    );
    expect(withBody.status).toBe(200);
    expect(withBody.headers.get('set-cookie')).toContain('angarika_admin_session=');
  });

  it('отклоняет некорректный basePath на регистрации', () => {
    for (const invalid of [
      'admin/api',
      '/admin/api/',
      '/',
      '/admin//api',
      '/admin?x=1',
      '/adm in',
    ]) {
      expect(() => createAdminFeature({ basePath: invalid })).toThrow(TypeError);
    }
    // Валидные варианты не падают и учитываются в маршрутах.
    for (const valid of ['/api', '/admin/api', '/a/b-c_d.e']) {
      expect(() => createAdminFeature({ basePath: valid })).not.toThrow();
    }
  });
});
