import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { requireAuth, requireRole, type AuthPort } from './auth.js';
import { defaultMessages } from './messages.js';
import type { StandardSchemaV1 } from './schema.js';

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function bearer(token: string): RequestInit {
  return { headers: { authorization: `Bearer ${token}` } };
}

const nameSchema: StandardSchemaV1<unknown, { name: string }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (typeof value !== 'object' || value === null) return { issues: [{ message: 'invalid' }] };
      const name = (value as { name?: unknown }).name;
      if (typeof name !== 'string') return { issues: [{ message: 'invalid' }] };
      return { value: { name } };
    },
  },
};

function makeAuth(): { auth: AuthPort; calls: () => number } {
  let calls = 0;

  return {
    calls: () => calls,
    auth: {
      verify(token) {
        calls += 1;

        if (token === 'admin') return { id: 'u1', roles: ['admin'] };
        if (token === 'user') return { id: 'u2', roles: ['user'] };
        if (token === 'boom') throw new Error('сломанный порт');
        return null;
      },
    },
  };
}

describe('guards', () => {
  it('requireAuth: без токена — 401 с текстом из словаря', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).get('/private', {
      guards: [requireAuth()],
      handler: () => ({ ok: true }),
    });

    const response = await app.fetch(request('/private'));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: 'unauthorized',
      error: defaultMessages.unauthorized,
    });
  });

  it('requireAuth: валидный токен пропускает, битый — 401', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).get('/private', {
      guards: [requireAuth()],
      handler: () => ({ ok: true }),
    });

    expect((await app.fetch(request('/private', bearer('admin')))).status).toBe(200);
    expect((await app.fetch(request('/private', bearer('nope')))).status).toBe(401);
  });

  it('requireRole в одиночку без principal — 401, а не 403', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).get('/admin', {
      guards: [requireRole('admin')],
      handler: () => ({ ok: true }),
    });

    const response = await app.fetch(request('/admin'));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ code: 'unauthorized' });
  });

  it('requireRole: роль не та — 403, роль есть — 200', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).get('/admin', {
      guards: [requireRole('admin')],
      handler: () => ({ ok: true }),
    });

    expect((await app.fetch(request('/admin', bearer('user')))).status).toBe(403);
    expect((await app.fetch(request('/admin', bearer('admin')))).status).toBe(200);
  });

  it('guards без auth-порта — TypeError при регистрации', () => {
    const app = createApp();

    expect(() => app.get('/private', { guards: [requireAuth()], handler: () => 'ok' })).toThrow(
      /auth-порт/u,
    );
  });

  it('401 раньше 400: guards до валидации', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).post('/users', {
      guards: [requireAuth()],
      body: nameSchema,
      handler: () => ({ ok: true }),
    });

    // Тело невалидно, токена нет — порядок даёт 401.
    const response = await app.fetch(
      request('/users', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    );

    expect(response.status).toBe(401);
  });

  it('исключение из порта — 500, а не 401', async () => {
    const { auth } = makeAuth();
    const app = createApp({ auth }).get('/private', {
      guards: [requireAuth()],
      handler: () => ({ ok: true }),
    });

    const response = await app.fetch(request('/private', bearer('boom')));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: 'internal_error' });
  });

  it('lazy principal: роут без guards не вызывает verify', async () => {
    const { auth, calls } = makeAuth();
    const app = createApp({ auth }).get('/open', (ctx) => ({ principal: ctx.principal }));

    const response = await app.fetch(request('/open', bearer('admin')));

    expect(response.status).toBe(200);
    expect(calls()).toBe(1);
  });

  it('lazy principal: без обращения к ctx.principal verify не вызывается', async () => {
    const { auth, calls } = makeAuth();
    const app = createApp({ auth }).get('/open', () => ({ ok: true }));

    await app.fetch(request('/open', bearer('admin')));

    expect(calls()).toBe(0);
  });

  it('IR видит guards как сериализуемые метаданные', () => {
    const { auth } = makeAuth();
    const app = createApp({ auth })
      .get('/private', { guards: [requireAuth()], handler: () => 'ok' })
      .get('/admin', {
        guards: [requireAuth(), requireRole('admin', 'owner')],
        handler: () => 'ok',
      });

    const routes = app.routes();

    expect(routes).toContainEqual({
      method: 'GET',
      path: '/private',
      guards: [{ name: 'auth' }],
    });
    expect(routes).toContainEqual({
      method: 'GET',
      path: '/admin',
      guards: [{ name: 'auth' }, { name: 'role', roles: ['admin', 'owner'] }],
    });
  });

  it('override словаря доходит до 401/403', async () => {
    const { auth } = makeAuth();
    const app = createApp({
      auth,
      messages: { unauthorized: 'Нужен вход', forbidden: 'Нет доступа' },
    }).get('/admin', { guards: [requireRole('admin')], handler: () => 'ok' });

    const unauthorized = await app.fetch(request('/admin'));
    expect(await unauthorized.json()).toMatchObject({ error: 'Нужен вход' });

    const forbidden = await app.fetch(request('/admin', bearer('user')));
    expect(await forbidden.json()).toMatchObject({ error: 'Нет доступа' });
  });
});
