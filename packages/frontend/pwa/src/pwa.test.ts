import { describe, expect, it } from 'vitest';
import { buildManifest } from './manifest.js';
import { buildServiceWorker } from './service-worker.js';

describe('manifest', () => {
  it('генерирует webmanifest из конфига', () => {
    const manifest = JSON.parse(
      buildManifest({
        name: 'Angarika',
        shortName: 'Ang',
        themeColor: '#123456',
        icons: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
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
      buildManifest({ name: 'X', icons: [{ src: '/x.png', sizes: '192x192' }] }),
    ).toThrow(/512x512/u);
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
});
