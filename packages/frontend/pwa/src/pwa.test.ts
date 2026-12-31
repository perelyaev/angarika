import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { buildManifest } from './manifest.js';
import { buildServiceWorker } from './service-worker.js';

describe('manifest', () => {
  it('генерирует webmanifest из конфига', () => {
    const manifest = JSON.parse(
      buildManifest({
        name: 'Angarika',
        shortName: 'Ang',
        themeColor: '#123456',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
        ],
      }),
    ) as Record<string, unknown>;

    expect(manifest).toMatchObject({
      name: 'Angarika',
      short_name: 'Ang',
      start_url: '/',
      display: 'standalone',
      theme_color: '#123456',
    });
  });

  it('требует icon 512x512', () => {
    expect(() =>
      buildManifest({
        name: 'X',
        icons: [{ src: '/x.png', sizes: '192x192' }],
      }),
    ).toThrow(/512x512/u);
  });

  it('требует icon 192x192', () => {
    expect(() =>
      buildManifest({ name: 'X', icons: [{ src: '/x.png', sizes: '512x512' }] }),
    ).toThrow(/192x192/u);
  });
});

describe('service worker', () => {
  it('force-cache → stale-while-revalidate, no-store → network/offline', () => {
    const sw = buildServiceWorker({
      version: '1',
      routes: [
        { prefix: '/docs', mode: 'force-cache' },
        { prefix: '/account', mode: 'no-store' },
      ],
      networkOnly: ['/api', '/auth'],
    });

    expect(sw).toContain('staleWhileRevalidate');
    expect(sw).toContain('networkOrOffline');
    expect(sw).toContain('"/api"');
    expect(sw).toContain('"/account"');
    expect(sw).toContain("request.headers.get('x-angarika-navigation')");
  });

  it('network-first отдаёт свежую сеть и кэширует её для офлайна', async () => {
    const harness = createSwHarness(
      buildServiceWorker({
        version: 'network-first',
        routes: [{ prefix: '/', mode: 'network-first' }],
        shell: [],
      }),
    );
    await harness.install();
    harness.setOnline();
    const fresh = await harness.fetchEvent('/');
    expect(await fresh.text()).toBe('online');

    harness.setOffline();
    const offline = await harness.fetchEvent('/');
    expect(await offline.text()).toBe('online');
  });

  it('не кэширует не-GET и network-only пути', () => {
    const sw = buildServiceWorker({ version: '2', routes: [] });
    expect(sw).toContain("request.method !== 'GET'");
    expect(sw).toContain('NETWORK_ONLY.some');
  });

  it('навигационный фрагмент не попадает в кэш', async () => {
    const harness = createSwHarness(
      buildServiceWorker({
        version: 'nav',
        routes: [{ prefix: '/docs', mode: 'force-cache' }],
      }),
    );
    await harness.install();
    harness.setOnline();
    const response = await harness.fetchEvent(
      '/docs',
      'navigate',
      new Headers({ 'x-angarika-navigation': '1' }),
    );

    expect(await response.text()).toBe('online');
    expect(harness.keys()).not.toContain('/docs');
  });

  it('networkOnly объединяется с дефолтами /api и /auth', () => {
    const sw = buildServiceWorker({
      version: '3',
      routes: [],
      networkOnly: ['/admin'],
    });
    expect(sw).toContain('"/api"');
    expect(sw).toContain('"/auth"');
    expect(sw).toContain('"/admin"');
  });

  it('офлайн-страница реально возвращается при падении сети', async () => {
    const sw = buildServiceWorker({
      version: 'offline',
      routes: [
        { prefix: '/docs', mode: 'force-cache' },
        { prefix: '/account', mode: 'no-store' },
      ],
    });
    const listeners = new Map<string, (event: FakeEvent) => void>();
    const store = new Map<string, FakeResponse>();
    const caches = {
      open: () =>
        Promise.resolve({
          addAll: (urls: string[]) => {
            for (const url of urls) store.set(url, new FakeResponse(url));
            return Promise.resolve();
          },
          match: (key: string | { url: string }) => {
            const url =
              typeof key === 'string'
                ? new URL(key, 'https://x').pathname
                : new URL(key.url).pathname;
            return Promise.resolve(store.get(url));
          },
          put: () => Promise.resolve(),
        }),
      match: (key: string | { url: string }) => {
        const url =
          typeof key === 'string' ? new URL(key, 'https://x').pathname : new URL(key.url).pathname;
        const found = store.get(url);
        return Promise.resolve(found);
      },
      keys: () => Promise.resolve([]),
      delete: () => Promise.resolve(true),
    };
    const sandbox = {
      self: {
        addEventListener: (type: string, listener: (event: FakeEvent) => void) => {
          listeners.set(type, listener);
        },
        skipWaiting: () => undefined,
        clients: { claim: () => undefined },
      },
      caches,
      fetch: () => Promise.reject(new Error('offline')),
      Response: FakeResponse,
      URL,
    };
    runInNewContext(sw, sandbox);

    let installed: Promise<unknown> | undefined;
    listeners.get('install')?.({
      waitUntil: (promise) => {
        installed = promise;
      },
    });
    await installed;
    expect(store.has('/offline')).toBe(true);

    for (const path of ['/docs/page', '/account']) {
      const event: FakeEvent = {
        request: {
          method: 'GET',
          url: `https://x${path}`,
          mode: 'navigate',
          headers: new Headers(),
        },
        respondWith: (promise) => {
          event.response = promise;
        },
      };
      listeners.get('fetch')?.(event);
      const response = (await event.response) as FakeResponse;
      expect(response.url).toBe('/offline');
    }

    const imageEvent: FakeEvent = {
      request: {
        method: 'GET',
        url: 'https://x/docs/image.png',
        mode: 'cors',
        headers: new Headers(),
      },
      respondWith: (promise) => {
        imageEvent.response = promise;
      },
    };
    listeners.get('fetch')?.(imageEvent);
    expect(((await imageEvent.response) as FakeResponse).url).toBe('');
  });

  it('SW держит ревалидацию через waitUntil, офлайн только navigate и фильтрует кэш', () => {
    const sw = buildServiceWorker({
      version: '4',
      routes: [{ prefix: '/docs', mode: 'force-cache' }],
    });
    expect(sw).toContain('event.waitUntil(network');
    expect(sw).toContain("request.mode !== 'navigate'");
    expect(sw).toContain('no-store|private');
    expect(sw).toContain('set-cookie');
    expect(sw).toContain('MAX_CACHE_ENTRIES');
  });

  it('trimCache сохраняет precache OFFLINE и офлайн-навигация остаётся рабочей', async () => {
    const harness = createSwHarness(
      buildServiceWorker({
        version: 'trim',
        routes: [{ prefix: '/docs', mode: 'force-cache' }],
        maxCacheEntries: 3,
      }),
    );
    await harness.install();
    harness.setOnline();
    await harness.fetchEvent('/docs/a');
    await harness.fetchEvent('/docs/b');

    expect(harness.keys()).toContain('/offline');
    expect(harness.keys()).not.toContain('/docs/a');

    harness.setOffline();
    const fallback = await harness.fetchEvent('/docs/missing');
    expect(await fallback.text()).toBe('precache');
  });

  it('ошибка cache.put не ломает успешный сетевой ответ', async () => {
    const harness = createSwHarness(
      buildServiceWorker({
        version: 'quota',
        routes: [{ prefix: '/docs', mode: 'force-cache' }],
      }),
      { putRejects: true },
    );
    await harness.install();
    harness.setOnline();
    const response = await harness.fetchEvent('/docs/page');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('online');
  });

  it('отклоняет невалидный maxCacheEntries', () => {
    expect(() =>
      buildServiceWorker({
        version: 'bad',
        routes: [],
        maxCacheEntries: 0,
      }),
    ).toThrow(/maxCacheEntries/u);
  });

  it('query-варианты precache-пути не защищены от вытеснения', async () => {
    const harness = createSwHarness(
      buildServiceWorker({
        version: 'query',
        routes: [{ prefix: '/', mode: 'force-cache' }],
        shell: ['/'],
        maxCacheEntries: 3,
      }),
    );
    await harness.install();
    harness.setOnline();
    for (let index = 0; index < 20; index += 1) {
      await harness.fetchEvent(`/?page=${String(index)}`);
    }

    expect(harness.keys().length).toBeLessThanOrEqual(3);
    expect(harness.keys()).toContain('/');
    expect(harness.keys()).toContain('/offline');
  });
});

class FakeResponse {
  readonly ok = true;
  constructor(readonly url: string) {}
  static error(): FakeResponse {
    return new FakeResponse('');
  }
  clone(): this {
    return this;
  }
}

interface FakeEvent {
  request?: { method: string; url: string; mode?: string; headers?: Headers };
  respondWith?: (promise: Promise<unknown>) => void;
  waitUntil?: (promise: Promise<unknown>) => void;
  response?: Promise<unknown>;
}

interface SwHarness {
  install: () => Promise<void>;
  fetchEvent: (path: string, mode?: string, headers?: Headers) => Promise<Response>;
  setOnline: () => void;
  setOffline: () => void;
  keys: () => string[];
}

function createSwHarness(sw: string, options: { putRejects?: boolean } = {}): SwHarness {
  const listeners = new Map<string, (event: FakeEvent) => void>();
  const store = new Map<string, Response>();
  let online = false;
  const keyOf = (key: string | { url: string }): string => {
    const raw = typeof key === 'string' ? key : key.url;
    const url = new URL(raw, 'https://x');
    return url.pathname + url.search;
  };
  const cache = {
    addAll: (urls: string[]) => {
      for (const url of urls)
        store.set(new URL(url, 'https://x').pathname, new Response('precache'));
      return Promise.resolve();
    },
    match: (key: string | { url: string }) => Promise.resolve(store.get(keyOf(key))),
    put: (key: string | { url: string }, value: Response) => {
      if (options.putRejects) return Promise.reject(new Error('quota'));
      store.set(keyOf(key), value);
      return Promise.resolve();
    },
    keys: () => Promise.resolve([...store.keys()].map((path) => ({ url: `https://x${path}` }))),
    delete: (key: string | { url: string }) => {
      store.delete(keyOf(key));
      return Promise.resolve(true);
    },
  };
  const caches = {
    open: () => Promise.resolve(cache),
    keys: () => Promise.resolve(['angarika-test']),
    delete: () => Promise.resolve(true),
    match: (key: string | { url: string }) => Promise.resolve(store.get(keyOf(key))),
  };
  const sandbox = {
    self: {
      addEventListener: (type: string, listener: (event: FakeEvent) => void) => {
        listeners.set(type, listener);
      },
      skipWaiting: () => undefined,
      clients: { claim: () => undefined },
    },
    caches,
    fetch: () =>
      online
        ? Promise.resolve(new Response('online', { status: 200 }))
        : Promise.reject(new Error('offline')),
    Response,
    Headers,
    URL,
  };
  runInNewContext(sw, sandbox);

  return {
    install: async () => {
      let pending: Promise<unknown> | undefined;
      listeners.get('install')?.({
        waitUntil: (promise) => {
          pending = promise;
        },
      });
      await pending;
    },
    fetchEvent: async (path: string, mode = 'navigate', headers = new Headers()) => {
      const event: FakeEvent = {
        request: { method: 'GET', url: `https://x${path}`, mode, headers },
        waitUntil: () => undefined,
        respondWith: (promise) => {
          event.response = promise;
        },
      };
      listeners.get('fetch')?.(event);
      return (await event.response) as Response;
    },
    setOnline: () => {
      online = true;
    },
    setOffline: () => {
      online = false;
    },
    keys: () => [...store.keys()],
  };
}
