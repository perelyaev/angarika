import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { requireAuth, requireRole } from './auth.js';
import { HttpError } from './errors.js';
import type { RequestLike } from './http.js';

function upgradeRequest(path: string, headers: Record<string, string> = {}): RequestLike {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );

  const [pathname = '/'] = path.split('?');

  return {
    url: `http://localhost${path}`,
    pathname,
    method: 'GET',
    headers: {
      get: (name: string): string | null => normalized[name.toLowerCase()] ?? null,
      has: (name: string): boolean => normalized[name.toLowerCase()] !== undefined,
    },
    text: () => Promise.resolve(''),
  };
}

describe('App.upgrade()', () => {
  it('принимает апгрейд и отдаёт params/query/headers', async () => {
    const app = createApp().ws('/chat/:room', () => undefined);

    const decision = await app.upgrade(upgradeRequest('/chat/general?token=abc'));

    expect(decision.type).toBe('accept');
    if (decision.type !== 'accept') return;

    expect(decision.handshake.params).toEqual({ room: 'general' });
    expect(decision.handshake.query.get('token')).toBe('abc');
    expect(typeof decision.handler).toBe('function');
  });

  it('отклоняет апгрейд без WS-роута', async () => {
    const app = createApp();

    const decision = await app.upgrade(upgradeRequest('/nope'));

    expect(decision.type).toBe('reject');
    if (decision.type !== 'reject') return;

    expect(decision.response.status).toBe(404);
  });

  it('middleware может отклонить апгрейд через HttpError', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      if (ctx.header('authorization') === null) {
        throw new HttpError(401, 'Нет токена');
      }
      await next();
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(upgradeRequest('/chat'));

    expect(decision.type).toBe('reject');
    if (decision.type !== 'reject') return;

    expect(decision.response.status).toBe(401);
  });

  it('middleware с токеном пропускает апгрейд', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      if (ctx.header('authorization') === null) {
        throw new HttpError(401, 'Нет токена');
      }
      await next();
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(upgradeRequest('/chat', { authorization: 'Bearer token' }));

    expect(decision.type).toBe('accept');
  });

  it('middleware, замкнувший цепочку, отклоняет апгрейд', async () => {
    const app = createApp();

    app.use(async () => {
      // Не вызываем next() — апгрейд не должен пройти.
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(upgradeRequest('/chat'));

    expect(decision.type).toBe('reject');
    if (decision.type !== 'reject') return;

    expect(decision.response.status).toBe(403);
  });

  it('GET и WS на одном пути сосуществуют', async () => {
    const app = createApp()
      .get('/chat', () => ({ http: true }))
      .ws('/chat', () => undefined);

    const http = await app.fetch(new Request('http://localhost/chat'));
    expect(http.status).toBe(200);
    await expect(http.json()).resolves.toEqual({ http: true });

    const decision = await app.upgrade(upgradeRequest('/chat'));
    expect(decision.type).toBe('accept');
  });

  it('прогоняет общий middleware на апгрейде', async () => {
    const seen: string[] = [];
    const app = createApp();

    app.use(async (_ctx, next) => {
      seen.push('middleware');
      await next();
    });
    app.ws('/chat', () => undefined);

    await app.upgrade(upgradeRequest('/chat'));

    expect(seen).toEqual(['middleware']);
  });

  it('принимает subprotocol, который предложил клиент', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      ctx.webSocket({ subprotocol: 'v2' });
      await next();
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(
      upgradeRequest('/chat', { 'sec-websocket-protocol': 'v1, v2' }),
    );

    expect(decision.type).toBe('accept');
    if (decision.type !== 'accept') return;

    expect(decision.subprotocol).toBe('v2');
  });

  it('отклоняет subprotocol, которого клиент не предлагал', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      ctx.webSocket({ subprotocol: 'v3' });
      await next();
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(
      upgradeRequest('/chat', { 'sec-websocket-protocol': 'v1, v2' }),
    );

    expect(decision.type).toBe('reject');
    if (decision.type !== 'reject') return;

    expect(decision.response.status).toBe(400);
    expect(decision.response.body).toContain('invalid_subprotocol');
  });

  it('пропускает в handshake только whitelist-заголовки', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      ctx.webSocket({
        subprotocol: 'v2',
        headers: [
          ['sec-websocket-protocol', 'v2'],
          ['x-evil', '1'],
        ],
      });
      await next();
    });
    app.ws('/chat', () => undefined);

    const decision = await app.upgrade(upgradeRequest('/chat', { 'sec-websocket-protocol': 'v2' }));

    expect(decision.type).toBe('accept');
    if (decision.type !== 'accept') return;

    expect(decision.headers).toEqual([['sec-websocket-protocol', 'v2']]);
  });

  it('WS guards: без токена — reject 401, с токеном — accept и principal в handshake', async () => {
    const app = createApp({
      auth: {
        verify(token) {
          return token === 'good' ? { id: 'u1', roles: ['admin'] } : null;
        },
      },
    }).ws('/chat', { guards: [requireAuth(), requireRole('admin')], handler: () => undefined });

    const rejected = await app.upgrade(upgradeRequest('/chat'));
    expect(rejected.type).toBe('reject');
    if (rejected.type === 'reject') expect(rejected.response.status).toBe(401);

    const accepted = await app.upgrade(upgradeRequest('/chat', { authorization: 'Bearer good' }));
    expect(accepted.type).toBe('accept');
    if (accepted.type === 'accept') {
      expect(accepted.handshake.principal).toEqual({ id: 'u1', roles: ['admin'] });
    }
  });

  it('WS guards без auth-порта — TypeError при регистрации', () => {
    const app = createApp();

    expect(() => app.ws('/chat', { guards: [requireAuth()], handler: () => undefined })).toThrow(
      /auth-порт/u,
    );
  });

  it('messages в WS-опциях попадают в IR', () => {
    const inbound = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: () => ({ value: undefined }),
      },
    } as const;
    const outbound = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: () => ({ value: undefined }),
      },
    } as const;
    const app = createApp().ws('/chat', {
      messages: { inbound, outbound },
      handler: () => undefined,
    });

    const info = app.routes().find((route) => route.method === 'WS');

    expect(info?.messages).toEqual({ inbound, outbound });
  });

  it('без messages IR не содержит поле', () => {
    const app = createApp().ws('/chat', () => undefined);

    expect(app.routes().find((route) => route.method === 'WS')?.messages).toBeUndefined();
  });

  it('allowedOrigins: чужой или отсутствующий Origin — 403 до апгрейда', async () => {
    const app = createApp();

    app.use(async (ctx, next) => {
      ctx.webSocket({ allowedOrigins: ['https://app.test'] });
      await next();
    });
    app.ws('/chat', () => undefined);

    const allowed = await app.upgrade(upgradeRequest('/chat', { origin: 'https://app.test' }));
    expect(allowed.type).toBe('accept');

    for (const headers of [{ origin: 'https://evil.test' }, {}]) {
      const decision = await app.upgrade(upgradeRequest('/chat', headers));
      expect(decision.type).toBe('reject');
      if (decision.type !== 'reject') return;
      expect(decision.response.status).toBe(403);
    }
  });
});
