import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { HttpError } from './errors.js';
import { nullLogger, type LoggerPort } from './logger.js';
import type { SpanPort, TracerPort } from './tracing.js';
import type { StandardSchemaV1 } from './schema.js';

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

describe('App', () => {
  it('setLogger подменяет логгер после создания', () => {
    const app = createApp();
    const logger: LoggerPort = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };

    app.setLogger(logger);

    expect(app.logger).toBe(logger);
    expect(app.loggerConfigured).toBe(true);
  });

  it('tracer получает спан запроса, статус, длительность и ошибку', async () => {
    const spans: {
      name: string;
      attributes: Record<string, unknown>;
      status: number | undefined;
      ended: boolean;
    }[] = [];
    const tracer: TracerPort = {
      startSpan(name, attributes) {
        const state: {
          name: string;
          attributes: Record<string, unknown>;
          status: number | undefined;
          ended: boolean;
        } = { name, attributes: { ...attributes }, status: undefined, ended: false };
        spans.push(state);
        const span: SpanPort = {
          setAttribute(key, value) {
            if (key === 'http.status_code') state.status = Number(value);
            state.attributes[key] = value;
          },
          end() {
            state.ended = true;
          },
        };
        return span;
      },
    };
    const app = createApp({ tracer })
      .get('/ok', () => 'ok')
      .get('/fail', () => {
        throw new HttpError(500, 'boom');
      });

    await app.fetch(request('/ok'));
    await app.fetch(request('/fail'));

    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({
      name: 'http.request',
      attributes: { 'http.method': 'GET', 'http.route': '/ok', 'http.status_code': 200 },
      ended: true,
    });
    expect(spans[1]).toMatchObject({
      attributes: { 'http.status_code': 500, error: 'boom' },
      ended: true,
    });
  });

  it('ошибка tracer не ломает запрос', async () => {
    const app = createApp({
      tracer: {
        startSpan() {
          throw new Error('tracer down');
        },
      },
    }).get('/', () => 'ok');

    await expect(app.fetch(request('/'))).resolves.toMatchObject({ status: 200 });
  });

  it('http.route — шаблон, 4xx не error, 5xx Response — http_500', async () => {
    const spans: { attributes: Record<string, unknown>; ended: boolean }[] = [];
    const tracer: TracerPort = {
      startSpan(name, attributes) {
        const state = { attributes: { ...attributes } as Record<string, unknown>, ended: false };
        spans.push(state);
        return {
          setAttribute(key, value) {
            state.attributes[key] = value;
          },
          end() {
            state.ended = true;
          },
        };
      },
    };
    const app = createApp({ tracer })
      .get('/users/:id', () => 'ok')
      .get('/teapot', () => new Response('x', { status: 500 }));

    await app.fetch(request('/users/123'));
    await app.fetch(request('/missing'));
    await app.fetch(request('/teapot'));

    expect(spans[0]?.attributes['http.route']).toBe('/users/:id');
    expect(spans[1]?.attributes).toMatchObject({
      'http.route': '<unmatched>',
      'http.status_code': 404,
    });
    expect(spans[1]?.attributes.error).toBeUndefined();
    expect(spans[2]?.attributes).toMatchObject({ 'http.status_code': 500, error: 'http_500' });
    expect(spans.every((span) => span.ended)).toBe(true);
  });

  it('end вызывается, даже если setAttribute/end падают', async () => {
    let ends = 0;
    const app = createApp({
      tracer: {
        startSpan: () => ({
          setAttribute() {
            throw new Error('attribute failed');
          },
          end() {
            ends += 1;
          },
        }),
      },
    }).get('/', () => 'ok');

    await expect(app.fetch(request('/'))).resolves.toMatchObject({ status: 200 });
    expect(ends).toBe(1);
  });

  it('loggerConfigured различает явный nullLogger и дефолт', () => {
    expect(createApp().loggerConfigured).toBe(false);
    expect(createApp({ logger: nullLogger }).loggerConfigured).toBe(true);
    expect(() => createApp({ logger: {} as LoggerPort })).toThrow(TypeError);
    expect(() => createApp().setLogger({} as LoggerPort)).toThrow(TypeError);
  });

  it('бросает при конфликте имён параметров на одном уровне', () => {
    const app = createApp();
    app.get('/users/:id', () => 'ok');

    expect(() => app.get('/users/:name', () => 'ok')).toThrow(TypeError);
  });

  it('не-схема в роуте — TypeError при регистрации, с именем поля', () => {
    const app = createApp();

    expect(() =>
      app.post('/users', {
        body: { not: 'a schema' } as unknown as StandardSchemaV1,
        handler: () => 'ok',
      }),
    ).toThrow(/body.*Standard Schema/u);
  });

  it('возвращает JSON с GET', async () => {
    const app = createApp();
    app.get('/health', () => ({ ok: true }));

    const response = await app.fetch(request('/health'));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('сохраняет валидный входящий x-request-id', async () => {
    const app = createApp();
    app.get('/id', (ctx) => ({ requestId: ctx.requestId }));

    const response = await app.fetch(
      request('/id', { headers: { 'x-request-id': 'client-req-123' } }),
    );

    expect(response.headers.get('x-request-id')).toBe('client-req-123');
    await expect(response.json()).resolves.toEqual({ requestId: 'client-req-123' });
  });

  it('невалидный x-request-id заменяется, а не отклоняет запрос', async () => {
    const app = createApp();
    app.get('/id', (ctx) => ({ requestId: ctx.requestId }));

    for (const bad of ['bad id', 'short']) {
      const response = await app.fetch(request('/id', { headers: { 'x-request-id': bad } }));
      const body = (await response.json()) as { requestId: string };

      expect(response.status).toBe(200);
      expect(body.requestId).not.toBe(bad);
      expect(response.headers.get('x-request-id')).toBe(body.requestId);
    }
  });

  it('не-ASCII x-request-id заменяется на уровне RequestLike', async () => {
    const app = createApp();
    app.get('/id', (ctx) => ctx.requestId);

    const response = await app.handle({
      url: 'http://localhost/id',
      method: 'GET',
      headers: { get: () => 'идентификатор', has: () => true },
      text: () => Promise.resolve(''),
    });

    expect(response.headers.find(([key]) => key === 'x-request-id')?.[1]).not.toBe('идентификатор');
  });

  it('параллельные запросы получают разные requestId', async () => {
    const app = createApp();
    app.get('/id', (ctx) => ctx.requestId);

    const ids = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.fetch(request('/id')).then((response) => response.text()),
      ),
    );

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('500-ответ содержит requestId в заголовке и теле', async () => {
    const app = createApp();
    app.get('/boom', () => {
      throw new Error('boom');
    });

    const response = await app.fetch(request('/boom'));
    const body = (await response.json()) as { requestId: string };
    const header = response.headers.get('x-request-id');

    expect(response.status).toBe(500);
    expect(header).toBeTruthy();
    expect(body.requestId).toBe(header);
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

  it('wildcard ловит и пустой остаток, конкретный маршрут приоритетнее', async () => {
    const app = createApp();
    app.get('/files/*', (ctx) => ({ rest: ctx.params['*'] }));
    app.get('/files', () => ({ exact: true }));

    await expect((await app.fetch(request('/files'))).json()).resolves.toEqual({ exact: true });

    const withoutExact = createApp().get('/files/*', (ctx) => ({ rest: ctx.params['*'] }));
    await expect((await withoutExact.fetch(request('/files'))).json()).resolves.toEqual({
      rest: '',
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

    app.use((ctx) => {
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

  it('ctx.text возвращает Response-совместимый объект', async () => {
    const app = createApp().get('/', (ctx) => ctx.text('ok'));

    const response = await app.fetch(request('/'));

    expect(response).toBeInstanceOf(Response);
    expect(response.headers.get('content-type')).toContain('text/plain');
    await expect(response.text()).resolves.toBe('ok');
  });

  it('заголовки лёгкого ответа читаются и меняются как у Response', async () => {
    const app = createApp().get('/', (ctx) => {
      const response = ctx.text('ok');
      // Обращение к headers превращает лёгкий ответ в настоящий Response,
      // и правка должна дойти до клиента.
      response.headers.set('x-custom', 'value');
      return response;
    });

    const response = await app.fetch(request('/'));

    expect(response.headers.get('x-custom')).toBe('value');
    await expect(response.text()).resolves.toBe('ok');
  });

  it('ctx.json сохраняет свой content-type', async () => {
    const app = createApp().get('/', (ctx) => ctx.json({ ok: true }, { status: 201 }));

    const response = await app.fetch(request('/'));

    expect(response.status).toBe(201);
    expect(response.headers.get('content-type')).toContain('application/json');
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('отдаёт тело Response потоком, не собирая его целиком', async () => {
    const app = createApp().get('/stream', () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('первый '));
          controller.enqueue(encoder.encode('второй'));
          controller.close();
        },
      });

      return new Response(stream, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    });

    const response = await app.fetch(request('/stream'));

    await expect(response.text()).resolves.toBe('первый второй');
  });

  it('кэшированный 404 не портится middleware', async () => {
    const app = createApp();

    app.use(async (_ctx, next) => {
      try {
        await next();
      } catch (error) {
        // Пытаемся испортить общий объект ошибки — Object.freeze должен помешать.
        try {
          (error as { details?: unknown }).details = { leaked: true };
        } catch {
          /* ожидаемо: объект заморожен */
        }
        throw error;
      }
    });

    await (await app.fetch(request('/nope'))).json();
    const second = await app.fetch(request('/nope'));
    const body = (await second.json()) as Record<string, unknown>;

    expect(second.status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: 'not_found' });
    expect(body).not.toHaveProperty('details');
  });

  it('дубликат роута — TypeError, первый обработчик не теряется', async () => {
    const app = createApp().get('/dup', () => 'first');

    expect(() => app.get('/dup', () => 'second')).toThrow(/уже зарегистрирован/u);

    await expect((await app.fetch(request('/dup'))).json()).resolves.toBe('first');
  });

  it('дубликат path-параметра — TypeError на регистрации', () => {
    expect(() => createApp().get('/a/:id/:id', () => 'x')).toThrow(
      /Дубликат параметра :id в пути \/a\/:id\/:id/u,
    );
  });

  it('wildcard не последним сегментом — TypeError на регистрации', () => {
    expect(() => createApp().get('/a/*/b', () => 'x')).toThrow(/только последним сегментом/u);
  });

  it('wildcard должен быть отдельным сегментом', () => {
    expect(() => createApp().get('/a/*:id', () => 'x')).toThrow(/отдельным сегментом/u);
    expect(() => createApp().get('/a/b*', () => 'x')).toThrow(/отдельным сегментом/u);
  });

  it('имя параметра ограничено буквами, цифрами и подчёркиванием', () => {
    expect(() => createApp().get('/a/:bad-name', () => 'x')).toThrow(/Некорректное имя параметра/u);
  });

  it('двоеточие внутри статического сегмента — не параметр', async () => {
    const app = createApp().get('/time/12:30', () => 'static');

    await expect((await app.fetch(request('/time/12:30'))).json()).resolves.toBe('static');
  });

  it('405 + Allow для существующего пути с другим методом', async () => {
    const app = createApp()
      .get('/only-get', () => 'ok')
      .post('/only-get', () => 'post');
    const response = await app.fetch(request('/only-get', { method: 'PUT' }));

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD, POST');
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: 'method_not_allowed',
    });
  });

  it('405 не выполняет guards — нет оракула авторизации', async () => {
    let checks = 0;
    const guard = {
      name: 'counting',
      check() {
        checks += 1;
        throw new HttpError(401, 'no');
      },
    };
    const app = createApp({ auth: { verify: () => ({ id: 'user' }) } }).get('/secure', {
      guards: [guard],
      handler: () => 'ok',
    });

    const response = await app.fetch(request('/secure', { method: 'POST' }));

    expect(response.status).toBe(405);
    expect(checks).toBe(0);
  });

  it('405 для wildcard-пути', async () => {
    const app = createApp().get('/files/*', () => 'ok');
    const response = await app.fetch(request('/files/a/b', { method: 'POST' }));

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD');
  });

  it('Allow объединяет static и :param, которые умеет матчить matcher', async () => {
    const app = createApp()
      .get('/u/:id', () => 'param')
      .post('/u/me', () => 'static');
    const response = await app.fetch(request('/u/me', { method: 'DELETE' }));

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET, HEAD, POST');
  });

  it('неизвестный путь с телом — 404, тело не парсится', async () => {
    const app = createApp();
    const response = await app.fetch(
      request('/missing', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"broken"',
      }),
    );

    expect(response.status).toBe(404);
  });

  it('коллизия operationId — TypeError на регистрации', () => {
    const app = createApp().get('/users/:id', () => 'a');

    expect(() => app.get('/users:id', () => 'b')).toThrow(/Коллизия operationId «get_users_id»/u);
  });

  it('битый JSON — 400 invalid_body, а не 500', async () => {
    const app = createApp().post('/json', (ctx) => ctx.body);
    const response = await app.fetch(
      request('/json', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"broken"',
      }),
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ ok: false, code: 'invalid_body' });
    expect(body.error).toBe('Некорректное тело запроса');
  });

  it('не-Schema в WS messages — TypeError при регистрации', () => {
    const app = createApp();

    expect(() =>
      app.ws('/chat', {
        messages: { inbound: { not: 'a schema' } as unknown as StandardSchemaV1 },
        handler: () => undefined,
      }),
    ).toThrow(/messages\.inbound.*Standard Schema/u);
  });

  it('ctx.url кэшируется на запрос', async () => {
    let same = false;
    const app = createApp().get('/cache', (ctx) => {
      same = ctx.url === ctx.url;
      return { path: ctx.path, a: ctx.query.get('a') };
    });

    const response = await app.fetch(request('/cache?a=1'));

    await expect(response.json()).resolves.toEqual({ path: '/cache', a: '1' });
    expect(same).toBe(true);
  });

  it('ctx.redirect резолвит относительный путь от request.url', async () => {
    const app = createApp().get('/go', (ctx) => ctx.redirect('/login'));

    const response = await app.fetch(request('/go'));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('http://localhost/login');
  });

  it('ctx.redirect не уводит относительный ввод на чужой origin', async () => {
    const variants = [
      '//evil.example/login',
      ' //evil.example/login',
      '\t//evil.example/login',
      '/\\evil.example/login',
      '\\\\evil.example/login',
      '/\t/evil.example/login',
    ];

    for (const url of variants) {
      const app = createApp().get('/go', (ctx) => ctx.redirect(url));
      const response = await app.fetch(request('/go'));
      expect(response.status, url).toBe(500);
    }
  });

  it('ctx.redirect не принимает не-http(s) абсолютные схемы', async () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) {
      const app = createApp().get('/go', (ctx) => ctx.redirect(url));
      const response = await app.fetch(request('/go'));
      expect(response.status, url).toBe(500);
    }
  });

  it('декодирует именованные параметры, битое кодирование — 400', async () => {
    const app = createApp()
      .get('/u/:name', (ctx) => ({ name: ctx.params.name }))
      .get('/files/*', (ctx) => ({ rest: ctx.params['*'] }));

    const decoded = await app.fetch(request('/u/john%20doe'));
    await expect(decoded.json()).resolves.toEqual({ name: 'john doe' });

    const bad = await app.fetch(request('/u/%ZZ'));
    expect(bad.status).toBe(400);

    const nul = await app.fetch(request('/u/a%00b'));
    expect(nul.status).toBe(400);

    // Wildcard остаётся сырым: %2F не должен становиться границей сегмента.
    const wildcard = await app.fetch(request('/files/a%2Fb/c'));
    await expect(wildcard.json()).resolves.toEqual({ rest: 'a%2Fb/c' });

    const wildcardNul = await app.fetch(request('/files/a%00b'));
    expect(wildcardNul.status).toBe(400);
  });
});
