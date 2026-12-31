export type CacheMode = 'force-cache' | 'no-store' | 'network-first';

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
  /** Максимум записей кэша; по умолчанию 100. */
  readonly maxCacheEntries?: number;
}

export const DEFAULT_NETWORK_ONLY = ['/api', '/auth'] as const;
const DEFAULT_MAX_CACHE_ENTRIES = 100;

/**
 * Генерирует service worker: force-cache → stale-while-revalidate,
 * no-store → network-only, network-first → свежая сеть с кэшем для офлайна.
 */
export function buildServiceWorker(options: ServiceWorkerOptions): string {
  if (options.version.trim() === '') throw new TypeError('sw: version обязателен');
  const routes = JSON.stringify(options.routes);
  const networkOnly = JSON.stringify([
    ...new Set([...DEFAULT_NETWORK_ONLY, ...(options.networkOnly ?? [])]),
  ]);
  const shell = JSON.stringify(options.shell ?? ['/']);
  const offline = JSON.stringify(options.offlineUrl ?? '/offline');
  const maxEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError('sw: maxCacheEntries должен быть целым >= 1');
  }
  const precache = [...new Set([...(options.shell ?? ['/']), options.offlineUrl ?? '/offline'])];
  const precacheUrls = precache.map((entry) => {
    const url = new URL(entry, 'https://placeholder');
    return url.pathname + url.search;
  });

  return `const VERSION = ${JSON.stringify(options.version)};
const CACHE = 'angarika-' + VERSION;
const ROUTES = ${routes};
const NETWORK_ONLY = ${networkOnly};
const SHELL = ${shell};
const OFFLINE = ${offline};
const PRECACHE = ${JSON.stringify(precache)};
const PRECACHE_URLS = new Set(${JSON.stringify(precacheUrls)});
const MAX_CACHE_ENTRIES = ${String(maxEntries)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)),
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

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

function isCacheable(response) {
  if (!response.ok || response.redirected) return false;
  if (response.headers.has('set-cookie')) return false;
  const cacheControl = response.headers.get('cache-control') || '';
  return !/no-store|private/i.test(cacheControl);
}

async function trimCache(cache) {
  const keys = await cache.keys();
  let excess = keys.length - MAX_CACHE_ENTRIES;
  for (const key of keys) {
    if (excess <= 0) break;
    const keyUrl = new URL(key.url);
    if (PRECACHE_URLS.has(keyUrl.pathname + keyUrl.search)) continue;
    await cache.delete(key);
    excess -= 1;
  }
}

async function offlineFallback(request) {
  if (request.mode !== 'navigate') return Response.error();
  return (await caches.match(OFFLINE)) || Response.error();
}

async function networkOrOffline(request) {
  try {
    return await fetch(request);
  } catch {
    return offlineFallback(request);
  }
}

async function networkFirst(event, request) {
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      event.waitUntil((async () => {
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
          await trimCache(cache);
        } catch {
          // Кэширование — best effort: свежий ответ важнее кэша.
        }
      })());
    }
    return response;
  } catch {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    return offlineFallback(request);
  }
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then(async (response) => {
    if (isCacheable(response)) {
      try {
        await cache.put(request, response.clone());
        await trimCache(cache);
      } catch {
        // Кэширование — best effort: сетевой ответ не теряем из-за Cache API.
      }
    }
    return response;
  }).catch(() => undefined);
  if (cached) {
    event.waitUntil(network.then(() => undefined));
    return cached;
  }
  return (await network) || (await offlineFallback(request));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Навигационный фрагмент и полный документ живут по одному URL, но
  // заголовок не входит в ключ Cache API: такие запросы всегда идут в сеть.
  if (request.headers.get('x-angarika-navigation') === '1') {
    event.respondWith(fetch(request));
    return;
  }

  const url = new URL(request.url);
  if (NETWORK_ONLY.some((prefix) => matchesPrefix(url.pathname, prefix))) return;

  const route = ROUTES.find((item) => matchesPrefix(url.pathname, item.prefix));
  if (route === undefined) return;

  event.respondWith(
    route.mode === 'force-cache'
      ? staleWhileRevalidate(event, request)
      : route.mode === 'network-first'
        ? networkFirst(event, request)
        : networkOrOffline(request),
  );
});
`;
}
