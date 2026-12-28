import { afterEach, describe, expect, it } from 'vitest';
import { connect } from 'node:net';
import { createApp, nullLogger, type LoggerPort } from '@angarika/core';
import { serve, type ListenHandle } from './index.js';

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
    richRequest?: boolean;
    trustedProxies?: readonly string[];
    securityHeaders?: boolean;
    keepAliveTimeout?: number;
    headersTimeout?: number;
    requestTimeout?: number;
    publicOrigin?: string;
    logger?: LoggerPort | false;
    health?: { readyCheck?: () => boolean | Promise<boolean> };
  } = {},
): Promise<Running> {
  const handle = serve(app, { port: 0, host: '127.0.0.1', logger: false, ...options });
  await handle.ready();
  return { handle, url: `http://127.0.0.1:${String(handle.port)}` };
}

function stop(handle: ListenHandle): Promise<void> {
  return handle.shutdown({ signal: AbortSignal.timeout(1000) }).then(() => undefined);
}

/** Сырой HTTP-запрос: нужен, чтобы задать произвольный Host и не зависеть от fetch. */
function rawHttp(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(request));
    let data = '';

    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      data += chunk;
    });
    socket.on('close', () => {
      resolve(data);
    });
    socket.on('error', reject);
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(data);
    });
  });
}

describe('serve()', () => {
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

  it('настраивает таймауты сервера', async () => {
    const app = createApp().get('/health', () => ({ ok: true }));
    const instance = await startServer(app, {
      keepAliveTimeout: 65_000,
      headersTimeout: 66_000,
      requestTimeout: 120_000,
    });
    running.push(instance);

    expect(instance.handle.server.keepAliveTimeout).toBe(65_000);
    expect(instance.handle.server.headersTimeout).toBe(66_000);
    expect(instance.handle.server.requestTimeout).toBe(120_000);
  });

  it('headersTimeout обязан быть больше keepAliveTimeout', () => {
    expect(() =>
      serve(createApp(), { port: 0, keepAliveTimeout: 5_000, headersTimeout: 1_000 }),
    ).toThrow(TypeError);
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

    const instance = await startServer(app);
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

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, { richRequest });
      running.push(instance);

      for (const path of ['/json', '/text']) {
        const response = await fetch(`${instance.url}${path}`);
        await response.text();

        expect(
          response.headers.get('content-length'),
          `${path} rich=${String(richRequest)}`,
        ).toBeTruthy();
        expect(response.headers.get('transfer-encoding')).toBeNull();
      }
    }
  });

  it('HEAD отдаёт заголовки без тела', async () => {
    const app = createApp().get('/json', () => ({ ok: true, payload: 'x'.repeat(100) }));

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, { richRequest });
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
      stream: typeof (ctx.request as { clone?: unknown }).clone === 'function',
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

  it('Host не меняет маршрут, невалидный Host — 400, валидный — ctx.host', async () => {
    const app = createApp()
      .get('/public', () => ({ route: 'public' }))
      .get('/secret/x', () => ({ route: 'secret' }))
      .get('/host', (ctx) => ({ host: ctx.host, url: ctx.request.url }));

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, { richRequest });
      running.push(instance);
      const port = instance.handle.port;
      const label = `rich=${String(richRequest)}`;

      for (const host of ['a/secret', 'a@b', 'localhost:99999999', '[::1', 'exa mple']) {
        const trick = await rawHttp(
          port,
          `GET /x HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
        );
        expect(trick, `${label} ${host}`).toContain('400 Bad Request');
      }

      const valid = await rawHttp(
        port,
        'GET /host HTTP/1.1\r\nHost: Example.COM:8080\r\nConnection: close\r\n\r\n',
      );
      expect(valid, label).toContain('"host":"example.com:8080"');
      expect(valid, label).toContain('"url":"http://localhost/host"');

      const noHost = await rawHttp(port, 'GET /x HTTP/1.0\r\n\r\n');
      expect(noHost, label).toContain('404 Not Found');
    }
  });

  it('dot-сегменты канонизируются одинаково в fast и rich', async () => {
    const app = createApp()
      .get('/files/*', (ctx) => ({ file: ctx.params['*'] }))
      .get('/admin/panel', () => ({ panel: true }));

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, { richRequest });
      running.push(instance);
      const port = instance.handle.port;
      const label = `rich=${String(richRequest)}`;

      const traversal = await rawHttp(
        port,
        'GET /files/../../etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
      );
      expect(traversal, label).toContain('404 Not Found');

      const encoded = await rawHttp(
        port,
        'GET /files/%2e%2e/%2e%2e/etc/passwd HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
      );
      expect(encoded, label).toContain('404 Not Found');

      const normalized = await rawHttp(
        port,
        'GET /files/a/../b HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n',
      );
      expect(normalized, label).toContain('"file":"b"');
    }
  });

  it('X-Forwarded-For: невалидные значения отбрасываются, порт срезается', async () => {
    const app = createApp().get('/', (ctx) => ({ ip: ctx.request.ip }));
    const instance = await startServer(app, { trustedProxies: ['127.0.0.1'] });
    running.push(instance);
    const port = instance.handle.port;

    const valid = await rawHttp(
      port,
      'GET / HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: 1.2.3.4:5555\r\nConnection: close\r\n\r\n',
    );
    expect(valid).toContain('"ip":"1.2.3.4"');

    for (const value of ['<script>alert(1)</script>', '1.2.3.4:abc', 'x'.repeat(300)]) {
      const invalid = await rawHttp(
        port,
        `GET / HTTP/1.1\r\nHost: x\r\nX-Forwarded-For: ${value}\r\nConnection: close\r\n\r\n`,
      );
      expect(invalid, value).toContain('"ip":"127.0.0.1"');
    }
  });

  it('publicOrigin задаёт origin для абсолютных ссылок; путь отклоняется', async () => {
    const app = createApp().get('/me', (ctx) => ({
      url: ctx.request.url,
      absolute: new URL('/login', ctx.request.url).href,
    }));

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, {
        richRequest,
        publicOrigin: 'https://api.example.com',
      });
      running.push(instance);

      const response = await fetch(`${instance.url}/me`);
      await expect(response.json()).resolves.toEqual({
        url: 'https://api.example.com/me',
        absolute: 'https://api.example.com/login',
      });
    }

    expect(() => serve(app, { publicOrigin: 'ftp://api.example.com' })).toThrow(TypeError);
    expect(() => serve(app, { publicOrigin: 'https://api.example.com/base' })).toThrow(TypeError);
    for (const invalid of [
      'https://api.example.com/?a=1',
      'https://user:pass@api.example.com',
      'https://api.example.com/#hash',
      '/relative',
    ]) {
      expect(() => serve(app, { publicOrigin: invalid }), invalid).toThrow(TypeError);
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

    for (const richRequest of [false, true]) {
      const instance = await startServer(app, { richRequest });
      running.push(instance);

      const response = await fetch(`${instance.url}/stream`);

      expect(response.headers.get('content-length'), `rich=${String(richRequest)}`).toBeNull();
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

  it('trustedProxies принимает CIDR', async () => {
    const app = createApp().get('/ip', (ctx) => ({ ip: ctx.ip }));
    const server = await startServer(app, { trustedProxies: ['127.0.0.0/8'] });
    running.push(server);

    const forwarded = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    await expect(forwarded.json()).resolves.toEqual({ ip: '203.0.113.9' });
  });

  it('IPv6 CIDR не доверяет IPv4-пирам', async () => {
    const app = createApp().get('/ip', (ctx) => ({ ip: ctx.ip }));
    for (const trustedProxies of [['::/0'], ['::/64']]) {
      const server = await startServer(app, { trustedProxies });
      running.push(server);
      const response = await fetch(`${server.url}/ip`, {
        headers: { 'x-forwarded-for': '203.0.113.9' },
      });
      const body = (await response.json()) as { ip: string };
      expect(body.ip, trustedProxies.join(',')).toContain('127.0.0.1');
    }
  });

  it('нормализует mapped IPv6 в hex/uppercase и mapped CIDR', async () => {
    const app = createApp().get('/ip', (ctx) => ({ ip: ctx.ip }));
    const server = await startServer(app, { trustedProxies: ['127.0.0.1'] });
    running.push(server);

    const hexMapped = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '::ffff:7f00:1' },
    });
    await expect(hexMapped.json()).resolves.toEqual({ ip: '127.0.0.1' });

    const uppercase = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '::FFFF:10.0.0.5' },
    });
    await expect(uppercase.json()).resolves.toEqual({ ip: '10.0.0.5' });

    const nonMapped = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '::ffff:1:2:3:4' },
    });
    await expect(nonMapped.json()).resolves.toEqual({ ip: '::ffff:1:2:3:4' });

    const expandedMapped = await fetch(`${server.url}/ip`, {
      headers: { 'x-forwarded-for': '0:0:0:0:0:ffff:7f00:1' },
    });
    await expect(expandedMapped.json()).resolves.toEqual({ ip: '127.0.0.1' });

    const mappedCidr = await startServer(app, {
      trustedProxies: ['::ffff:127.0.0.0/104'],
    });
    running.push(mappedCidr);
    const fromMappedCidr = await fetch(`${mappedCidr.url}/ip`, {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    await expect(fromMappedCidr.json()).resolves.toEqual({ ip: '203.0.113.9' });

    const expandedCidr = await startServer(app, {
      trustedProxies: ['0:0:0:0:0:ffff:127.0.0.0/104'],
    });
    running.push(expandedCidr);
    const fromExpandedCidr = await fetch(`${expandedCidr.url}/ip`, {
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    await expect(fromExpandedCidr.json()).resolves.toEqual({ ip: '203.0.113.9' });
  });

  it('trustedProxies отклоняет неверный CIDR', () => {
    for (const value of ['10.0.0.0/33', '10.0.0.0/-1', 'not-an-ip', '::1/129']) {
      expect(
        () =>
          serve(createApp(), {
            port: 0,
            host: '127.0.0.1',
            trustedProxies: [value],
          }),
        value,
      ).toThrow(TypeError);
    }
  });

  it('serve включает stdout-логгер по умолчанию, logger:false отключает', async () => {
    const app = createApp();
    const handle = serve(app, { port: 0, host: '127.0.0.1' });
    await handle.ready();
    expect(app.logger).not.toBe(nullLogger);
    await stop(handle);

    const quiet = createApp();
    const quietHandle = serve(quiet, { port: 0, host: '127.0.0.1', logger: false });
    await quietHandle.ready();
    expect(quiet.logger).toBe(nullLogger);
    await stop(quietHandle);
  });

  it('serve передаёт логи запросов явному logger', async () => {
    const entries: { message: string; fields: Record<string, unknown> }[] = [];
    const logger: LoggerPort = {
      debug: () => undefined,
      info: (message, fields) => {
        entries.push({ message, fields: { ...fields } });
      },
      warn: () => undefined,
      error: () => undefined,
    };
    const app = createApp().get('/', () => 'ok');
    const server = await startServer(app, { logger });

    await fetch(server.url);
    expect(entries.length).toBeGreaterThan(0);

    expect(entries[0]).toMatchObject({
      message: 'request',
      fields: { method: 'GET', status: 200, channel: 'http' },
    });
  });

  it('явный logger приложения сохраняется, nullLogger и false работают', async () => {
    const explicit: LoggerPort = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
    const app = createApp({ logger: explicit });
    const handle = serve(app, { port: 0, host: '127.0.0.1' });
    await handle.ready();
    expect(app.logger).toBe(explicit);
    await stop(handle);

    const quiet = createApp({ logger: nullLogger });
    const quietHandle = serve(quiet, { port: 0, host: '127.0.0.1' });
    await quietHandle.ready();
    expect(quiet.logger).toBe(nullLogger);
    await stop(quietHandle);

    const forcedOff = createApp({ logger: explicit });
    const offHandle = serve(forcedOff, { port: 0, host: '127.0.0.1', logger: false });
    await offHandle.ready();
    expect(forcedOff.logger).toBe(nullLogger);
    await stop(offHandle);
  });

  it('неудачный serve не меняет logger, невалидный logger отклоняется', () => {
    const app = createApp();
    expect(() => serve(app, { port: 0, host: '127.0.0.1', maxBodyBytes: -1 })).toThrow(TypeError);
    expect(app.logger).toBe(nullLogger);
    expect(app.loggerConfigured).toBe(false);

    expect(() =>
      serve(createApp(), {
        port: 0,
        host: '127.0.0.1',
        logger: {} as LoggerPort,
      }),
    ).toThrow(TypeError);

    const withWs = createApp().ws('/chat', () => undefined);
    expect(() => serve(withWs, { port: 0, host: '127.0.0.1' })).toThrow(/WS-транспорт/u);
    expect(withWs.logger).toBe(nullLogger);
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
