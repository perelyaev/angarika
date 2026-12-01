import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { HttpError } from './errors.js';

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

describe('App', () => {
  it('возвращает JSON с GET', async () => {
    const app = createApp();
    app.get('/health', () => ({ ok: true }));

    const response = await app.fetch(request('/health'));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('подставляет параметры маршрута', async () => {
    const app = createApp();
    app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

    await expect((await app.fetch(request('/users/42'))).json()).resolves.toEqual({ id: '42' });
  });

  it('ловит wildcard', async () => {
    const app = createApp();
    app.get('/files/*', (ctx) => ({ rest: ctx.params['*'] }));

    await expect((await app.fetch(request('/files/a/b.txt'))).json()).resolves.toEqual({
      rest: 'a/b.txt',
    });
  });

  it('возвращает 404 в едином формате', async () => {
    const app = createApp();
    const response = await app.fetch(request('/missing'));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ ok: false, code: 'not_found' });
  });

  it('превращает HttpError в ответ', async () => {
    const app = createApp();
    app.get('/forbidden', () => {
      throw new HttpError(403, 'Нет доступа', { code: 'forbidden' });
    });

    const response = await app.fetch(request('/forbidden'));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: 'Нет доступа' });
  });

  it('выполняет middleware по порядку', async () => {
    const app = createApp();
    const order: string[] = [];

    app.use(async (_ctx, next) => {
      order.push('first');
      await next();
    });
    app.use(async (_ctx, next) => {
      order.push('second');
      await next();
    });
    app.get('/', () => {
      order.push('handler');
      return { ok: true };
    });

    await app.fetch(request('/'));
    expect(order).toEqual(['first', 'second', 'handler']);
  });

  it('короткое замыкание: без next() handler не вызывается', async () => {
    const app = createApp();
    let handled = false;

    app.use(async (ctx) => {
      ctx.state.set('blocked', true);
    });
    app.get('/', () => {
      handled = true;
      return { ok: true };
    });

    const response = await app.fetch(request('/'));

    expect(handled).toBe(false);
    expect(response.status).toBe(204);
  });

  it('читает JSON-тело', async () => {
    const app = createApp();
    app.post('/notes', (ctx) => ({ text: (ctx.body as { text: string }).text }));

    const response = await app.fetch(
      request('/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'привет' }),
      }),
    );

    await expect(response.json()).resolves.toEqual({ text: 'привет' });
  });
});
