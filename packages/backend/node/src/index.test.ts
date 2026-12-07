import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { listen, serve, type ListenHandle } from './index.js';

interface Running {
  handle: ListenHandle;
  url: string;
}

/**
 * Поднимаем сервер на случайном порту (0) и ждём ready — так тест не
 * зависит от занятости конкретного порта и не конфликтует с параллельными.
 */
async function startServer(
  app: ReturnType<typeof createApp>,
  options: {
    fast?: boolean;
    richRequest?: boolean;
    trustedProxies?: readonly string[];
    securityHeaders?: boolean;
    health?: { readyCheck?: () => boolean | Promise<boolean> };
  } = {},
): Promise<Running> {
  const handle = serve(app, { port: 0, host: '127.0.0.1', ...options });
  await handle.ready();
  return { handle, url: `http://127.0.0.1:${String(handle.port)}` };
}

function stop(handle: ListenHandle): Promise<void> {
  return handle.shutdown({ signal: AbortSignal.timeout(1000) }).then(() => undefined);
}

describe('serve()', () => {
  it('listen — deprecated alias serve()', () => {
    // Проверяем сам deprecated-алиас — здесь его использование намеренное.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(listen).toBe(serve);
  });

  const running: Running[] = [];

  afterEach(async () => {
    await Promise.all(running.map((item) => stop(item.handle)));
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

    const instance = await startServer(app, { fast: true });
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
      const instance = await startServer(app, { fast });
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
      const instance = await startServer(app, { fast });
      running.push(instance);

      const response = await fetch(`${instance.url}/json`, { method: 'HEAD' });
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(text).toBe('');
      expect(response.headers.get('content-length')).toBeTruthy();
    }
  });

  it('по умолчанию fast, richRequest возвращает полный Request', async () => {
    const app = createApp().get('/inspect', (ctx) => ({
      pathname: ctx.request.pathname ?? null,
      clone: typeof (ctx.request as { clone?: unknown }).clone,
      stream: 'signal' in ctx.request,
      instance: ctx.request instanceof Request,
    }));

    const fast = await startServer(app);
    running.push(fast);
    const fastBody = await (await fetch(`${fast.url}/inspect`)).json();
    expect(fastBody).toEqual({
      pathname: '/inspect',
      clone: 'undefined',
      stream: false,
      instance: false,
    });

    const rich = await startServer(app, { richRequest: true });
    running.push(rich);
    const richBody = await (await fetch(`${rich.url}/inspect`)).json();
    expect(richBody).toEqual({
      pathname: null,
      clone: 'function',
      stream: true,
      instance: true,
    });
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
      const instance = await startServer(app, { fast });
      running.push(instance);

      const response = await fetch(`${instance.url}/stream`);

      expect(response.headers.get('content-length'), `fast=${String(fast)}`).toBeNull();
      await expect(response.text()).resolves.toBe('раз два');
    }
  });

  it('обрыв клиента отменяет тело Response в обоих режимах', async () => {
    let cancelled = 0;
    const timers: NodeJS.Timeout[] = [];

    const app = createApp().get('/tail', () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Поток «живой»: пишет постоянно, иначе сервер не узнает об обрыве,
          // пока не попробует записать следующий чанк.
          const timer = setInterval(() => {
            try {
              controller.enqueue(new TextEncoder().encode('x'.repeat(1024)));
            } catch {
              clearInterval(timer);
            }
          }, 20);

          timers.push(timer);
        },
        cancel() {
          cancelled += 1;
          for (const timer of timers) clearInterval(timer);
        },
      });

      return new Response(stream, { headers: { 'content-type': 'text/plain' } });
    });

    for (const options of [{}, { richRequest: true }]) {
      cancelled = 0;
      const instance = await startServer(app, options);
      running.push(instance);

      const abort = new AbortController();
      const response = await fetch(`${instance.url}/tail`, { signal: abort.signal });
      const body = response.body;

      if (body === null) throw new Error('нет тела ответа');

      const reader = body.getReader();
      await reader.read();

      abort.abort();

      // Отмена источника асинхронна: прокручиваем цикл событий до срабатывания.
      for (let attempt = 0; attempt < 50 && cancelled === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      for (const timer of timers.splice(0)) clearInterval(timer);

      expect(cancelled, `rich=${String(options.richRequest ?? false)}`).toBeGreaterThan(0);
    }
  });

  it('trusted proxy: XFF учитывается только для доверенного peer', async () => {
    const app = createApp().get('/ip', (ctx) => ({ ip: ctx.ip }));

    // Оба представления одного адреса должны давать одинаковое доверие.
    for (const trustedProxies of [['127.0.0.1'], ['::ffff:127.0.0.1']]) {
      const trusted = await startServer(app, { trustedProxies });
      running.push(trusted);
      const forwarded = await fetch(`${trusted.url}/ip`, {
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });
      await expect(forwarded.json()).resolves.toEqual({ ip: '203.0.113.9' });
    }

    const untrusted = await startServer(app);
    running.push(untrusted);
    const direct = await fetch(`${untrusted.url}/ip`, {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    const body = (await direct.json()) as { ip: string };
    expect(body.ip).toContain('127.0.0.1');
  });

  it('trusted proxy: XFF цепочка читается справа налево', async () => {
    const app = createApp().get('/ip', (ctx) => ({ ip: ctx.ip }));
    const server = await startServer(app, { trustedProxies: ['127.0.0.1'] });
    running.push(server);

    const spoofedLeft = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' },
    });
    await expect(spoofedLeft.json()).resolves.toEqual({ ip: '203.0.113.9' });

    const trustedRight = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '203.0.113.9, 127.0.0.1' },
    });
    await expect(trustedRight.json()).resolves.toEqual({ ip: '203.0.113.9' });
  });

  it('trustedProxies отклоняет CIDR при старте', () => {
    expect(() =>
      serve(createApp(), {
        port: 0,
        host: '127.0.0.1',
        trustedProxies: ['10.0.0.0/8'],
      }),
    ).toThrow(TypeError);
  });

  it('security headers по умолчанию и opt-out', async () => {
    const app = createApp().get('/headers', () => 'ok');

    const secured = await startServer(app);
    running.push(secured);
    const response = await fetch(`${secured.url}/headers`);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');

    const bare = await startServer(app, { securityHeaders: false });
    running.push(bare);
    const plain = await fetch(`${bare.url}/headers`);
    expect(plain.headers.get('x-content-type-options')).toBeNull();
  });

  it('health endpoints вне IR: live 200, ready 503 при false', async () => {
    const app = createApp().get('/livez', () => 'user route');
    const server = await startServer(app, {
      health: { readyCheck: () => false },
    });
    running.push(server);

    const live = await fetch(`${server.url}/livez`);
    expect(live.status).toBe(200);
    await expect(live.json()).resolves.toEqual({ ok: true });

    const ready = await fetch(`${server.url}/readyz`);
    expect(ready.status).toBe(503);
    await expect(ready.json()).resolves.toEqual({ ok: false, ready: false });

    // Health не попал в IR пользовательского приложения.
    expect(app.routes().map((route) => route.path)).toEqual(['/livez']);
  });

  it('Content-Length считает байты UTF-8, а не символы', async () => {
    const body = 'привет😀';
    const app = createApp().get('/utf8', (ctx) => ctx.text(body));

    for (const options of [{}, { richRequest: true }]) {
      const instance = await startServer(app, options);
      running.push(instance);

      const response = await fetch(`${instance.url}/utf8`);

      expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(body)));
      await expect(response.text()).resolves.toBe(body);
    }
  });

  it('конфликт fast/richRequest даёт предупреждение и rich выигрывает', async () => {
    const warnings: string[] = [];
    const app = createApp({
      logger: {
        debug() {
          /* no-op */
        },
        info() {
          /* no-op */
        },
        warn(message) {
          warnings.push(message);
        },
        error() {
          /* no-op */
        },
      },
    }).get('/flags', (ctx) => ({ clone: typeof (ctx.request as { clone?: unknown }).clone }));

    const instance = await startServer(app, { fast: true, richRequest: true });
    running.push(instance);

    await expect((await fetch(`${instance.url}/flags`)).json()).resolves.toEqual({
      clone: 'function',
    });
    expect(warnings).toContain('serve.flags.conflict');
  });

  it('413 при превышении maxBodyBytes, хендлер не вызывается', async () => {
    let handled = false;
    const app = createApp().post('/big', () => {
      handled = true;
      return { ok: true };
    });
    const handle = serve(app, { port: 0, host: '127.0.0.1', maxBodyBytes: 64 });
    await handle.ready();
    const instance = { handle, url: `http://127.0.0.1:${String(handle.port)}` };
    running.push(instance);

    const response = await fetch(`${instance.url}/big`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'a'.repeat(1024) }),
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(413);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(body).toMatchObject({ ok: false, code: 'payload_too_large' });
    expect(handled).toBe(false);
  });
});
