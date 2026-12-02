import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/backend-core';
import { listen } from './index.js';

interface Running {
  server: Server;
  url: string;
}

/**
 * Поднимаем сервер на случайном порту (0) и ждём onReady — так тест не
 * зависит от занятости конкретного порта и не конфликтует с параллельными.
 */
function startServer(app: ReturnType<typeof createApp>, fast = false): Promise<Running> {
  return new Promise((resolve) => {
    listen(app, {
      port: 0,
      host: '127.0.0.1',
      fast,
      onReady: (ready) => {
        const { port } = ready.address() as AddressInfo;
        resolve({ server: ready, url: `http://127.0.0.1:${String(port)}` });
      },
    });
  });
}

function stop(server: Server): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

describe('listen()', () => {
  const running: Running[] = [];

  afterEach(async () => {
    await Promise.all(running.map((item) => stop(item.server)));
    running.length = 0;
  });

  it('отдаёт JSON с заголовком x-request-id', async () => {
    const app = createApp().get('/health', () => ({ ok: true }));
    const instance = await startServer(app);
    running.push(instance);

    const response = await fetch(`${instance.url}/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('доносит тело POST до ctx.body', async () => {
    const app = createApp().post('/echo', (ctx) => ctx.body);
    const instance = await startServer(app);
    running.push(instance);

    const response = await fetch(`${instance.url}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'привет' }),
    });

    await expect(response.json()).resolves.toEqual({ text: 'привет' });
  });

  it('пробрасывает заголовки исходного запроса', async () => {
    const app = createApp().get('/', (ctx) => ({ custom: ctx.header('x-custom') }));
    const instance = await startServer(app);
    running.push(instance);

    const response = await fetch(`${instance.url}/`, { headers: { 'x-custom': 'value' } });

    await expect(response.json()).resolves.toEqual({ custom: 'value' });
  });

  it('возвращает 404 в едином формате', async () => {
    const app = createApp();
    const instance = await startServer(app);
    running.push(instance);

    const response = await fetch(`${instance.url}/nope`);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ ok: false, code: 'not_found' });
  });

  it('быстрый режим отдаёт те же ответы, что обычный', async () => {
    const app = createApp()
      .get('/health', () => ({ ok: true }))
      .post('/echo', (ctx) => ctx.body)
      .get('/text', (ctx) => ctx.text('ok'));

    const instance = await startServer(app, true);
    running.push(instance);

    const health = await fetch(`${instance.url}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-request-id')).toBeTruthy();
    await expect(health.json()).resolves.toEqual({ ok: true });

    const echo = await fetch(`${instance.url}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'привет' }),
    });
    await expect(echo.json()).resolves.toEqual({ text: 'привет' });

    const missing = await fetch(`${instance.url}/nope`);
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({ ok: false, code: 'not_found' });

    // Response из хендлера тоже должен работать в быстром режиме.
    const text = await fetch(`${instance.url}/text`);
    expect(text.headers.get('content-type')).toContain('text/plain');
    await expect(text.text()).resolves.toBe('ok');
  });

  it('выставляет Content-Length и не включает chunked', async () => {
    const app = createApp()
      .get('/json', () => ({ ok: true }))
      .get('/text', (ctx) => ctx.text('ok'));

    for (const fast of [false, true]) {
      const instance = await startServer(app, fast);
      running.push(instance);

      for (const path of ['/json', '/text']) {
        const response = await fetch(`${instance.url}${path}`);
        await response.text();

        expect(response.headers.get('content-length'), `${path} fast=${String(fast)}`).toBeTruthy();
        expect(response.headers.get('transfer-encoding')).toBeNull();
      }
    }
  });

  it('HEAD отдаёт заголовки без тела', async () => {
    const app = createApp().get('/json', () => ({ ok: true, payload: 'x'.repeat(100) }));

    for (const fast of [false, true]) {
      const instance = await startServer(app, fast);
      running.push(instance);

      const response = await fetch(`${instance.url}/json`, { method: 'HEAD' });
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(text).toBe('');
      expect(response.headers.get('content-length')).toBeTruthy();
    }
  });

  it('стримит тело Response в обоих режимах', async () => {
    const encoder = new TextEncoder();
    const app = createApp().get('/stream', () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('раз '));
          controller.enqueue(encoder.encode('два'));
          controller.close();
        },
      });

      return new Response(stream, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    });

    for (const fast of [false, true]) {
      const instance = await startServer(app, fast);
      running.push(instance);

      const response = await fetch(`${instance.url}/stream`);

      expect(response.headers.get('content-length'), `fast=${String(fast)}`).toBeNull();
      await expect(response.text()).resolves.toBe('раз два');
    }
  });
});
