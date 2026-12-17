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
  });

  it('не кэширует не-GET и network-only пути', () => {
    const sw = buildServiceWorker({ version: '2', routes: [] });
    expect(sw).toContain("request.method !== 'GET'");
    expect(sw).toContain('NETWORK_ONLY.some');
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
        request: { method: 'GET', url: `https://x${path}`, mode: 'navigate' },
        respondWith: (promise) => {
          event.response = promise;
        },
      };
      listeners.get('fetch')?.(event);
      const response = (await event.response) as FakeResponse;
      expect(response.url).toBe('/offline');
    }

    const imageEvent: FakeEvent = {
      request: { method: 'GET', url: 'https://x/docs/image.png', mode: 'cors' },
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
  request?: { method: string; url: string; mode?: string };
  respondWith?: (promise: Promise<unknown>) => void;
  waitUntil?: (promise: Promise<unknown>) => void;
  response?: Promise<unknown>;
}
