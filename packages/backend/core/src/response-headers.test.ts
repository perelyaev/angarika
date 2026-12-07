import { describe, expect, it } from 'vitest';
import { createApp, HttpError, type Middleware } from './index.js';

const marker: Middleware = async (ctx, next) => {
  ctx.setResponseHeader('x-middleware', '1');
  await next();
};

const shortCircuit: Middleware = (ctx) => {
  ctx.setResponseHeader('x-middleware', '1');
  return Promise.resolve();
};

describe('response headers из middleware', () => {
  it('добавляются к 200', async () => {
    const app = createApp()
      .use(marker)
      .get('/ok', () => 'ok');
    const response = await app.fetch(new Request('http://localhost/ok'));
    expect(response.headers.get('x-middleware')).toBe('1');
  });

  it('добавляются к 404 и HttpError', async () => {
    const app = createApp()
      .use(marker)
      .get('/missing', () => {
        throw new HttpError(418, 'teapot');
      });

    expect(
      (await app.fetch(new Request('http://localhost/nope'))).headers.get('x-middleware'),
    ).toBe('1');
    expect(
      (await app.fetch(new Request('http://localhost/missing'))).headers.get('x-middleware'),
    ).toBe('1');
  });

  it('короткое замыкание даёт 204 с заголовком', async () => {
    const app = createApp()
      .use(shortCircuit)
      .get('/x', () => 'x');
    const response = await app.fetch(new Request('http://localhost/x'));
    expect(response.status).toBe(204);
    expect(response.headers.get('x-middleware')).toBe('1');
  });

  it('заголовок хендлера имеет приоритет', async () => {
    const app = createApp()
      .use(marker)
      .get('/x', () => new Response('x', { headers: { 'x-middleware': 'handler' } }));

    const response = await app.fetch(new Request('http://localhost/x'));
    expect(response.headers.get('x-middleware')).toBe('handler');
  });
});
