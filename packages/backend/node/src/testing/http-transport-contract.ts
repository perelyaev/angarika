import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, HttpError, type App } from '@angarika/core';

/**
 * Транспорт в форме «запрос → ответ»: сеть или in-process — не важно.
 * `path` всегда относительный (`/contract/health`), абсолютный URL строит
 * харнесс: у сетевого транспорта — свой origin, у in-process — фиктивный.
 */
export interface HttpTransportHarness {
  request(path: string, init?: RequestInit): Promise<Response>;
  close?(): Promise<void>;
}

export type HttpTransportFactory = (
  app: App,
) => HttpTransportHarness | Promise<HttpTransportHarness>;

/** Фикстура приложения: маршруты, которые ожидает сьют. */
export function createHttpContractApp(): App {
  return createApp()
    .get('/contract/health', () => ({ ok: true }))
    .get('/contract/users/:id', (ctx) => ({
      id: ctx.params.id,
      verbose: ctx.query.get('verbose'),
    }))
    .post('/contract/echo', (ctx) => ({ body: ctx.body }))
    .get('/contract/header', (ctx) => ({ client: ctx.request.headers.get('x-client') }))
    .get('/contract/error', () => {
      throw new HttpError(418, 'teapot');
    })
    .get(
      '/contract/custom',
      () =>
        new Response('plain', {
          status: 201,
          headers: { 'content-type': 'text/plain', 'x-custom': 'yes' },
        }),
    );
}

/**
 * Общий контракт HTTP-транспорта: маршруты, параметры, query, тело, заголовки,
 * 404 и HttpError. Сьют проверяет транспорт, а не конкретный сервер.
 */
export function describeHttpTransportContract(label: string, factory: HttpTransportFactory): void {
  describe(`HTTP transport contract: ${label}`, () => {
    let harness: HttpTransportHarness | undefined;

    beforeEach(async () => {
      harness = await factory(createHttpContractApp());
    });

    afterEach(async () => {
      await harness?.close?.();
      harness = undefined;
    });

    it('GET: JSON и content-type', async () => {
      const response = await requireHarness(harness).request('/contract/health');
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      await expect(response.json()).resolves.toEqual({ ok: true });
    });

    it('параметры маршрута и query доходят до обработчика', async () => {
      const response = await requireHarness(harness).request('/contract/users/42?verbose=1');
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ id: '42', verbose: '1' });
    });

    it('POST: JSON-тело проходит без потерь', async () => {
      const response = await requireHarness(harness).request('/contract/echo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'привет', nested: { n: 1 } }),
      });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        body: { text: 'привет', nested: { n: 1 } },
      });
    });

    it('заголовки запроса доходят до обработчика', async () => {
      const response = await requireHarness(harness).request('/contract/header', {
        headers: { 'x-client': 'contract-suite' },
      });
      await expect(response.json()).resolves.toEqual({ client: 'contract-suite' });
    });

    it('неизвестный путь — 404', async () => {
      const response = await requireHarness(harness).request('/contract/missing');
      expect(response.status).toBe(404);
    });

    it('HttpError превращается в статус и сообщение', async () => {
      const response = await requireHarness(harness).request('/contract/error');
      expect(response.status).toBe(418);
      const body = (await response.json()) as { message?: string; error?: string };
      expect(JSON.stringify(body)).toContain('teapot');
    });

    it('ответ с явным статусом и заголовками не переписывается', async () => {
      const response = await requireHarness(harness).request('/contract/custom');
      expect(response.status).toBe(201);
      expect(response.headers.get('x-custom')).toBe('yes');
      await expect(response.text()).resolves.toBe('plain');
    });
  });
}

function requireHarness(harness: HttpTransportHarness | undefined): HttpTransportHarness {
  if (harness === undefined) throw new Error('HTTP harness не создан');
  return harness;
}
