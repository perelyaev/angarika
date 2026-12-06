import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createSiteApp } from './app.js';

const app = createSiteApp();

function get(path: string): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`));
}

describe('сайт на Angarika', () => {
  it('лендинг отдаётся как html', async () => {
    const response = await get('/');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('Одна схема');
  });

  it('страницы-директории отдают index.html', async () => {
    const response = await get('/playground/');

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Playground');
  });

  it('ассеты кешируются immutable, html — no-cache', async () => {
    const asset = await get('/assets/site.css');
    const page = await get('/');

    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(page.headers.get('cache-control')).toBe('no-cache');
  });

  it('/healthz отвечает 200 и не трогает статику', async () => {
    const response = await get('/healthz');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('несуществующая страница — 404', async () => {
    const response = await get('/missing');

    expect(response.status).toBe(404);
  });

  it('блог и статья отдаются', async () => {
    const index = await get('/blog/');
    const article = await get('/blog/from-ir-to-mailbox/');

    expect(index.status).toBe(200);
    expect(await index.text()).toContain('Блог');
    expect(article.status).toBe(200);
    expect(await article.text()).toContain('От схемы в IR до письма в ящике');
  });

  it('Atom-фид отдаётся с постоянным id записи', async () => {
    const response = await get('/blog/feed.xml');
    const xml = await response.text();

    expect(response.status).toBe(200);
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
    expect(xml).toContain('<id>https://angarika.ru/blog/from-ir-to-mailbox/</id>');
    expect(xml).toContain('<updated>2026-12-05T21:34:20+08:00</updated>');
  });

  it('playground/openapi.json не отстаёт от версии пакета', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    const document = JSON.parse(
      await readFile(new URL('../static/playground/openapi.json', import.meta.url), 'utf8'),
    ) as { info: { version: string } };

    expect(document.info.version).toBe(manifest.version);
  });
});
