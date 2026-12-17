import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, type App } from '@angarika/core';
import { serve, type ListenHandle } from '@angarika/node';
import { buildManifest, buildServiceWorker } from '@angarika/pwa';
import { createPageHandler, type PageRoute } from '@angarika/render-react';
import type { PageBuildEntry, PageBuildManifest } from '@angarika/render-react/build-pages';
import { ASSET_VERSION } from './app/version.js';

/** docs-site слушает только loopback: наружу публикует nginx. */
export const DEFAULT_PORT = 3002;
export const DEFAULT_HOST = '127.0.0.1';

/** Исходник кастомной 404 относительно `app/`. */
const NOT_FOUND_FILE = '404/page.tsx';
const BUILD_HINT = 'сначала соберите страницы: pnpm pages:build';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));

/**
 * Корень docs-site: `tsx server.ts` и `node dist/server.js` должны находить
 * один и тот же `app/`, `.angarika/pages` и `public`.
 */
export const PROJECT_ROOT =
  basename(moduleDirectory) === 'dist' ? dirname(moduleDirectory) : moduleDirectory;

export interface DocsRoutes {
  readonly pages: readonly PageRoute[];
  /** SHA-256 сборки страниц; меняется от правки любого её файла. */
  readonly hash: string;
  /** Кастомная 404 из manifest; без неё handler отвечает текстом. */
  readonly notFound?: PageRoute;
}

export interface DocsSiteOptions {
  readonly projectRoot?: string;
  /** По умолчанию `<projectRoot>/.angarika/pages`. */
  readonly buildDir?: string;
}

/**
 * Единственный источник маршрутов — `manifest.json` из `pages:build`.
 * Отдельного `pages.json`/повторного сканера нет: manifest уже содержит
 * `route` и `source` каждой страницы.
 */
export function loadDocsRoutes(projectRoot: string = PROJECT_ROOT): DocsRoutes {
  const manifestPath = join(projectRoot, '.angarika', 'pages', 'manifest.json');

  if (!existsSync(manifestPath)) {
    throw new Error(`docs-site: нет сборки страниц (${manifestPath}). ${BUILD_HINT}`);
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`docs-site: не удалось прочитать manifest ${manifestPath}`, { cause: error });
  }

  const manifest = parsed as Partial<PageBuildManifest>;
  const rawPages: unknown = manifest.pages;

  if (!Array.isArray(rawPages)) {
    throw new Error(`docs-site: manifest ${manifestPath} не содержит pages[] — пересоберите`);
  }

  const entries = rawPages as readonly PageBuildEntry[];
  const built: RoutedPageEntry[] = [];

  for (const entry of entries) {
    if (entry.kind !== 'page' && entry.kind !== 'markdown') continue;

    if (typeof entry.route !== 'string') {
      throw new Error(`docs-site: страница ${entry.file} в manifest без route — пересоберите`);
    }

    built.push({ ...entry, route: entry.route });
  }

  const notFoundEntry = built.find((entry) => entry.file === NOT_FOUND_FILE);
  const pages = built
    .filter((entry) => entry !== notFoundEntry)
    .map((entry) => ({ route: entry.route, file: entry.source }));
  const notFound =
    notFoundEntry === undefined
      ? undefined
      : { route: notFoundEntry.route, file: notFoundEntry.source };

  const hash = typeof manifest.hash === 'string' && manifest.hash !== '' ? manifest.hash : 'dev';
  return notFound === undefined ? { pages, hash } : { pages, hash, notFound };
}

type RoutedPageEntry = PageBuildEntry & { readonly route: string };

/** Каталог статики: `dist/public` в проде, `public` при `tsx server.ts`. */
function staticDirectory(projectRoot: string): string {
  const distPublic = join(projectRoot, 'dist', 'public');
  if (moduleDirectory === join(projectRoot, 'dist') && existsSync(distPublic)) return distPublic;

  return join(projectRoot, 'public');
}

function readStyle(projectRoot: string): string {
  const path = join(staticDirectory(projectRoot), 'style.css');

  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`docs-site: нет ${path}. ${BUILD_HINT} (public копируется build-шагом)`, {
      cause: error,
    });
  }
}

function readFavicon(projectRoot: string): string {
  return readFileSync(join(staticDirectory(projectRoot), 'favicon.svg'), 'utf8');
}

function readStaticPng(projectRoot: string, name: string): Uint8Array<ArrayBuffer> {
  const file = readFileSync(join(staticDirectory(projectRoot), 'icons', name));
  const bytes = new Uint8Array(file.byteLength);
  bytes.set(file);
  return bytes;
}

/**
 * Приложение docs-site: security-заголовки, `/healthz`, CSS и все страницы
 * через render-handler с кастомной 404. Чистая сборка без `listen` — тестам
 * достаточно `app.fetch`.
 */
export function createDocsSiteApp(options: DocsSiteOptions = {}): App {
  const projectRoot = options.projectRoot ?? PROJECT_ROOT;
  const buildDir = options.buildDir ?? join(projectRoot, '.angarika', 'pages');
  const routes = loadDocsRoutes(projectRoot);
  const style = readStyle(projectRoot);
  const favicon = readFavicon(projectRoot);
  const icon192 = readStaticPng(projectRoot, 'icon-192.png');
  const icon512 = readStaticPng(projectRoot, 'icon-512.png');
  const indexPath = join(buildDir, 'search-index.json');

  if (!existsSync(indexPath)) {
    throw new Error(`docs-site: нет ${indexPath}. ${BUILD_HINT} (search:index)`);
  }

  let index: unknown;
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (error) {
    throw new Error(`docs-site: битый ${indexPath}`, { cause: error });
  }

  if (
    typeof index !== 'object' ||
    index === null ||
    !('version' in index) ||
    index.version !== 1 ||
    !('pages' in index) ||
    !Array.isArray(index.pages)
  ) {
    throw new Error(`docs-site: неверный формат ${indexPath} (version/pages)`);
  }

  const app = createApp();
  const manifest = buildManifest({
    name: 'Angarika — документация',
    shortName: 'Angarika',
    description: 'Документация Angarika: быстрый старт, маршруты, очереди, React, CLI и деплой.',
    startUrl: '/docs',
    display: 'standalone',
    themeColor: '#0f172a',
    backgroundColor: '#ffffff',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
  const serviceWorker = buildServiceWorker({
    version: `docs-${ASSET_VERSION}-${routes.hash}`,
    routes: [
      { prefix: '/docs', mode: 'force-cache' },
      { prefix: '/', mode: 'force-cache' },
      { prefix: '/offline', mode: 'force-cache' },
      { prefix: '/style.css', mode: 'force-cache' },
      { prefix: '/icons', mode: 'force-cache' },
      { prefix: '/favicon.svg', mode: 'force-cache' },
    ],
    shell: [
      '/',
      '/docs',
      `/style.css?v=${ASSET_VERSION}`,
      '/favicon.svg',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
    ],
    offlineUrl: '/offline',
    networkOnly: ['/docs/search', '/healthz', '/sw.js', '/manifest.webmanifest'],
  });

  app.use(async (ctx, next) => {
    ctx.setResponseHeader('x-content-type-options', 'nosniff');
    ctx.setResponseHeader('referrer-policy', 'strict-origin-when-cross-origin');
    ctx.setResponseHeader('x-frame-options', 'SAMEORIGIN');
    await next();
  });

  app.get(
    '/healthz',
    () =>
      new Response('ok', {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        },
      }),
  );

  app.get(
    '/style.css',
    () =>
      new Response(style, {
        status: 200,
        headers: {
          'content-type': 'text/css; charset=utf-8',
          // Версия в ссылке (`style.css?v=<package version>`) делает файл иммутабельным.
          'cache-control': 'public, max-age=31536000, immutable',
        },
      }),
  );

  app.get(
    '/favicon.svg',
    () =>
      new Response(favicon, {
        status: 200,
        headers: {
          'content-type': 'image/svg+xml; charset=utf-8',
          'cache-control': 'public, max-age=86400',
        },
      }),
  );

  app.get(
    '/icons/icon-192.png',
    () =>
      new Response(icon192, {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=86400',
        },
      }),
  );

  app.get(
    '/icons/icon-512.png',
    () =>
      new Response(icon512, {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'cache-control': 'public, max-age=86400',
        },
      }),
  );

  app.get(
    '/manifest.webmanifest',
    () =>
      new Response(manifest, {
        status: 200,
        headers: {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'no-cache',
        },
      }),
  );

  app.get(
    '/sw.js',
    () =>
      new Response(serviceWorker, {
        status: 200,
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-cache',
          'service-worker-allowed': '/',
        },
      }),
  );

  const pageHandler = createPageHandler({
    root: join(projectRoot, 'app'),
    buildDir,
    pages: routes.pages,
    ...(routes.notFound === undefined ? {} : { notFound: routes.notFound }),
    onError: (error, page) => {
      console.error(`docs-site: ошибка рендера ${page.file}`, error);
    },
  });

  app.get('/*', async (ctx) => {
    const url = new URL(ctx.request.url);

    // Один канонический URL: /docs/queue/ → /docs/queue (query сохраняется).
    if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
      return new Response(null, {
        status: 301,
        headers: {
          location: `${url.pathname.replace(/\/+$/u, '')}${url.search}`,
        },
      });
    }

    const rendered = await pageHandler(ctx);
    const headers = new Headers(rendered.headers);
    if (url.pathname === '/docs/search') {
      headers.set('cache-control', 'no-store');
    } else if (rendered.status === 200 && ctx.request.method === 'GET') {
      headers.set('cache-control', 'public, max-age=0, must-revalidate');
    } else {
      return rendered;
    }
    return new Response(rendered.body, {
      status: rendered.status,
      statusText: rendered.statusText,
      headers,
    });
  });

  return app;
}

/** Запуск production/dev-сервера на 3002; `PORT`/`HOST` — override. */
export function startDocsSite(options: DocsSiteOptions = {}): ListenHandle {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const host = process.env.HOST ?? DEFAULT_HOST;

  if (!Number.isSafeInteger(port) || port <= 0) {
    throw new Error(`docs-site: PORT должен быть положительным целым, получено ${String(port)}`);
  }

  const app = createDocsSiteApp(options);

  return serve(app, { port, host, shutdownTimeout: 5000 });
}

const entry = process.argv[1];
const isMain = entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);

if (isMain) {
  const handle = startDocsSite();
  await handle.ready();
  console.log(`docs-site: http://${process.env.HOST ?? DEFAULT_HOST}:${String(handle.port)}`);

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await handle.shutdown();
    process.exit(0);
  };

  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
