import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '@angarika/backend-core';
import { serveStatic } from '@angarika/backend-static';

const ROOT = fileURLToPath(new URL('../static', import.meta.url));

/**
 * Сайт на самом Angarika: страницы и ассеты — через file-router.
 * HTML — no-cache (дефолт), хешированные ассеты — immutable.
 */
export function createSiteApp(): ReturnType<typeof createApp> {
  return (
    createApp()
      // Healthcheck для reverse proxy/мониторинга: без guards, без статики.
      .get('/healthz', () => ({ ok: true }))
      .get(
        '/assets/*',
        serveStatic({
          root: join(ROOT, 'assets'),
          cacheControl: 'public, max-age=31536000, immutable',
        }),
      )
      .get('/*', serveStatic({ root: ROOT }))
  );
}
