export type CacheMode = 'force-cache' | 'no-store';

export interface CacheRoute {
  readonly prefix: string;
  readonly mode: CacheMode;
}

export interface ServiceWorkerOptions {
  readonly version: string;
  readonly routes: readonly CacheRoute[];
  readonly offlineUrl?: string;
  readonly shell?: readonly string[];
  /** Пути без кэша: /api, /auth, вебхуки, мутации. */
  readonly networkOnly?: readonly string[];
}

export const DEFAULT_NETWORK_ONLY = ['/api', '/auth'] as const;

/**
 * Генерирует service worker: force-cache → stale-while-revalidate,
 * no-store → network-only с fallback на offline-страницу.
 */
export function buildServiceWorker(options: ServiceWorkerOptions): string {
  if (options.version.trim() === '') throw new TypeError('sw: version обязателен');
  const routes = JSON.stringify(options.routes);
  const networkOnly = JSON.stringify([
    ...new Set([...DEFAULT_NETWORK_ONLY, ...(options.networkOnly ?? [])]),
  ]);
  const shell = JSON.stringify(options.shell ?? ['/']);
  const offline = JSON.stringify(options.offlineUrl ?? '/offline');

  return `const VERSION = ${JSON.stringify(options.version)};
const CACHE = 'angarika-' + VERSION;
const ROUTES = ${routes};
const NETWORK_ONLY = ${networkOnly};
const SHELL = ${shell};
const OFFLINE = ${offline};

self.addEventListener('install', (event) => {
    event.waitUntil(
      caches.open(CACHE).then((cache) => cache.addAll([...new Set([...SHELL, OFFLINE])])),
    );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((key) => key.startsWith('angarika-') && key !== CACHE)
        .map((key) => caches.delete(key)),
    )),
  );
  self.clients.claim();
});

async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch {
    return (await caches.match(OFFLINE)) || Response.error();
  }
}

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => undefined);
  return cached || (await network) || (await caches.match(OFFLINE)) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (NETWORK_ONLY.some((prefix) => matchesPrefix(url.pathname, prefix))) return;

  const route = ROUTES.find((item) => matchesPrefix(url.pathname, item.prefix));
  if (route === undefined) return;

  event.respondWith(
    route.mode === 'force-cache'
      ? staleWhileRevalidate(request)
      : networkOrOffline(request),
  );
});
`;
}
