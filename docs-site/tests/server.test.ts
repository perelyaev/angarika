import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { App } from '@angarika/core';
import { createDocsSiteApp, loadDocsRoutes, PROJECT_ROOT } from '../server.js';
import { ASSET_VERSION } from '../app/nav.js';

/** CLI bin из workspace-линка: тест гоняет настоящий pages:build. */
function cliBin(): string {
  const path = join(PROJECT_ROOT, 'node_modules', '@angarika', 'cli', 'dist', 'bin.js');

  if (!existsSync(path)) {
    throw new Error(`docs-site: нет собранного CLI (${path}); выполните pnpm build`);
  }

  return path;
}

function buildPages(): void {
  execFileSync(process.execPath, [cliBin(), 'pages:build'], {
    cwd: PROJECT_ROOT,
    stdio: 'pipe',
  });
  execFileSync(process.execPath, [join(PROJECT_ROOT, 'scripts', 'search-index.mjs')], {
    cwd: PROJECT_ROOT,
    stdio: 'pipe',
  });
}

const htmlHeaders = { 'content-type': 'text/html; charset=utf-8' };

describe('docs-site server', () => {
  let app: App;

  beforeAll(() => {
    buildPages();
    app = createDocsSiteApp();
  }, 60_000);

  it('manifest даёт 11 контентных маршрутов и notFound отдельно', () => {
    const routes = loadDocsRoutes(PROJECT_ROOT);

    expect(routes.pages).toHaveLength(11);
    expect(routes.pages.map((page) => page.route).sort()).toEqual([
      '/',
      '/docs',
      '/docs/cli',
      '/docs/deployment',
      '/docs/faq',
      '/docs/getting-started',
      '/docs/queue',
      '/docs/react',
      '/docs/routing',
      '/docs/search',
      '/offline',
    ]);
    expect(routes.notFound).toEqual({ route: '/404', file: 'app/404/page.tsx' });
  });

  it('SSR smoke: title, sidebar, markdown и CSS', async () => {
    const response = await app.fetch(new Request('http://localhost/docs/getting-started'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(htmlHeaders['content-type']);
    expect(html).toMatch(/^<!doctype html>\n<html lang="ru">/u);
    expect(html).toContain('<title>Быстрый старт — документация Angarika</title>');
    expect(html).toContain(`style.css?v=${ASSET_VERSION}`);
    expect(html).toContain('class="sidebar-desktop"');
    expect(html).toContain('<a href="/docs/routing">Маршруты</a>');
    expect(html).toContain('<h1 id="быстрый-старт">Быстрый старт</h1>');
    expect(html).toContain('<pre><code class="hljs language-bash">');
    expect(html).toContain('npm create angarika@latest my-api');
    expect(html).toContain('class="docs-shell"');
    expect(html).toContain('class="breadcrumbs"');
    expect(html).toContain('aria-current="page">Быстрый старт</a>');
    expect(html).toContain('На этой странице');
  });

  it('лендинг рендерится без docs-layout, но с shell', async () => {
    const response = await app.fetch(new Request('http://localhost/'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<title>Angarika — TypeScript-бэкенд на явных контрактах</title>');
    expect(html).toContain('<h1 id="angarika">Angarika</h1>');
    expect(html).toContain('class="site-header"');
    expect(html).toContain('class="site-footer"');
    expect(html).toContain('href="/docs/getting-started"');
    expect(html).not.toContain('class="docs-shell"');
  });

  it('кастомная 404 рендерится в layout с status 404', async () => {
    const response = await app.fetch(new Request('http://localhost/no-such-page'));
    const html = await response.text();

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(html).toMatch(/^<!doctype html>/u);
    expect(html).toContain('<title>Страница не найдена — Angarika</title>');
    expect(html).toContain('class="site-header"');
    expect(html).toContain('<h1>Страница не найдена</h1>');
    expect(html).toContain('href="/docs/getting-started"');
  });

  it('/healthz отвечает 200 ok и не кэшируется', async () => {
    const response = await app.fetch(new Request('http://localhost/healthz'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('ok');
  });

  it('style.css отдаётся иммутабельно с версией в ссылке', async () => {
    const response = await app.fetch(new Request('http://localhost/style.css'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/css');
    expect(response.headers.get('cache-control')).toContain('immutable');
    expect(await response.text()).toContain('--accent');
  });

  it('layout подключает manifest, apple-touch-icon и регистрацию service worker', async () => {
    const response = await app.fetch(new Request('http://localhost/docs/getting-started'));
    const html = await response.text();

    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('rel="apple-touch-icon" href="/icons/icon-192.png"');
    expect(html).toContain("navigator.serviceWorker.register('/sw.js')");
  });

  it('manifest.webmanifest отдаётся с правильным MIME и полным PWA-манифестом', async () => {
    const response = await app.fetch(new Request('http://localhost/manifest.webmanifest'));
    const parsed = (await response.json()) as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: { src: string; sizes: string; type: string }[];
    };

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/manifest+json; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(parsed.name).toBe('Angarika — документация');
    expect(parsed.short_name).toBe('Angarika');
    expect(parsed.start_url).toBe('/docs');
    expect(parsed.display).toBe('standalone');
    expect(parsed.theme_color).toBe('#0f172a');
    expect(parsed.background_color).toBe('#ffffff');
    expect(parsed.icons).toEqual([
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ]);
  });

  it('sw.js отдаётся как JavaScript с версией сборки, precache стилей и иконок', async () => {
    const routes = loadDocsRoutes(PROJECT_ROOT);
    const response = await app.fetch(new Request('http://localhost/sw.js'));
    const js = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('service-worker-allowed')).toBe('/');
    expect(js).toContain(`const VERSION = "docs-${ASSET_VERSION}-${routes.hash}";`);
    expect(js).toContain(`"/style.css?v=${ASSET_VERSION}"`);
    expect(js).toContain('"/icons/icon-192.png"');
    expect(js).toContain('"/icons/icon-512.png"');
    expect(js).toContain('"/docs/search"');
    expect(js).toContain('const OFFLINE = "/offline";');
  });

  it('иконки 192/512 — настоящие PNG, доступные по путям из manifest', async () => {
    for (const [name, size] of [
      ['icon-192.png', 192],
      ['icon-512.png', 512],
    ] as const) {
      const response = await app.fetch(new Request(`http://localhost/icons/${name}`));
      const bytes = new Uint8Array(await response.arrayBuffer());
      const view = new DataView(bytes.buffer);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(response.headers.get('cache-control')).toBe('public, max-age=86400');
      expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(view.getUint32(16)).toBe(size);
      expect(view.getUint32(20)).toBe(size);
      expect(bytes.length).toBeGreaterThan(500);
    }
  });

  it('контент и /offline публично кэшируются, поиск и 404 — no-store', async () => {
    const offline = await app.fetch(new Request('http://localhost/offline'));
    const html = await offline.text();

    expect(offline.status).toBe(200);
    expect(html).toContain('Нет сети');
    expect(html).toContain('<title>Нет сети — Angarika</title>');
    expect(html).toContain('href="/docs"');
    expect(offline.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    for (const path of ['/', '/docs', '/docs/getting-started', '/offline']) {
      const response = await app.fetch(new Request(`http://localhost${path}`));
      expect(response.headers.get('cache-control'), path).toBe(
        'public, max-age=0, must-revalidate',
      );
    }
    for (const path of ['/docs/search?q=очередь', '/no-such-page']) {
      const response = await app.fetch(new Request(`http://localhost${path}`));
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }
  });

  it('служебная /offline не попадает в поисковый индекс', () => {
    const index = JSON.parse(
      readFileSync(join(PROJECT_ROOT, '.angarika', 'pages', 'search-index.json'), 'utf8'),
    ) as { pages: { route: string }[] };

    expect(index.pages.map((page) => page.route)).not.toContain('/offline');
    expect(index.pages).toHaveLength(9);
  });

  it('ставит security-заголовки на страницы и 404', async () => {
    for (const path of ['/', '/no-such-page']) {
      const response = await app.fetch(new Request(`http://localhost${path}`));

      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    }
  });

  it('все внутренние ссылки ведут на 200 (краулер, без # и https)', async () => {
    const seen = new Set<string>(['/']);
    const queue = ['/'];

    while (queue.length > 0) {
      const path = queue.shift();
      if (path === undefined) break;

      const response = await app.fetch(new Request(`http://localhost${path}`));

      expect(response.status, `${path} должен отвечать 200`).toBe(200);

      const html = await response.text();
      for (const href of internalLinks(html)) {
        if (seen.has(href)) continue;
        seen.add(href);
        queue.push(href);
      }
    }

    expect(seen.size).toBeGreaterThanOrEqual(8);
  });

  it('якоря «на этой странице» существуют в markdown-выводе', async () => {
    const pages = ['getting-started', 'routing', 'queue', 'react', 'cli', 'deployment', 'faq'];

    for (const page of pages) {
      const response = await app.fetch(new Request(`http://localhost/docs/${page}`));
      const html = await response.text();

      for (const match of html.matchAll(/<a href="#([^"]+)"/gu)) {
        const anchor = match[1];
        expect(anchor, page).toBeDefined();
        expect(html, `${page}#${anchor ?? ''}`).toContain(`id="${anchor ?? ''}"`);
      }
    }
  });

  it('/docs/search — SSR-форма и результаты; клиентский JS только регистрирует SW', async () => {
    const response = await app.fetch(new Request('http://localhost/docs/search?q=очередь'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('Поиск по документации');
    expect(html).toContain('action="/docs/search"');
    expect(html).toContain('href="/docs/queue');
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gu)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[1]).toContain("navigator.serviceWorker.register('/sw.js')");
  });
});

/** Только локальные ссылки: `#`, http(s), mailto и относительные — вне краулера. */
function internalLinks(html: string): string[] {
  const links: string[] = [];

  for (const match of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gu)) {
    const href = match[1];
    if (href === undefined) continue;
    if (!href.startsWith('/')) continue;
    if (href.startsWith('//') || href.startsWith('#') || href.startsWith('/#')) continue;

    links.push(href.split(/[?#]/u)[0] ?? href);
  }

  return links;
}

it('/docs — индексная страница, trailing slash редиректит на канонический URL', async () => {
  const localApp = createDocsSiteApp();
  const index = await localApp.fetch(new Request('http://localhost/docs'));
  expect(index.status).toBe(200);
  expect(await index.text()).toContain('<h1 id="документация-angarika">Документация Angarika</h1>');

  const slash = await localApp.fetch(new Request('http://localhost/docs/queue/?x=1'));
  expect(slash.status).toBe(301);
  expect(slash.headers.get('location')).toBe('/docs/queue?x=1');
});

it('manifest с page/markdown без route — ошибка, а не тихий фильтр', () => {
  const temp = mkdtempSync(join(tmpdir(), 'docs-manifest-'));
  try {
    mkdirSync(join(temp, '.angarika', 'pages'), { recursive: true });
    writeFileSync(
      join(temp, '.angarika', 'pages', 'manifest.json'),
      JSON.stringify({
        version: 1,
        pages: [{ kind: 'markdown', file: 'docs/x/page.md', source: 'app/docs/x/page.md' }],
      }),
    );

    expect(() => loadDocsRoutes(temp)).toThrow(/без route/u);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

it('ASSET_VERSION совпадает с версией монорепо', () => {
  const rootPackage = JSON.parse(
    readFileSync(join(PROJECT_ROOT, '..', 'package.json'), 'utf8'),
  ) as { version: string };
  expect(ASSET_VERSION).toBe(rootPackage.version);
});

it('q=<script> экранируется в SSR-ответе', async () => {
  const localApp = createDocsSiteApp();
  const q = encodeURIComponent('<script>alert(1)</script>');
  const response = await localApp.fetch(new Request(`http://localhost/docs/search?q=${q}`));
  const html = await response.text();

  expect(response.status).toBe(200);
  expect(html).not.toContain('<script>alert(1)</script>');
});
