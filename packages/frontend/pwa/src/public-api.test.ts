import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pwa from './index.js';

describe('публичный API @angarika/pwa', () => {
  it('не меняется незаметно: golden-снапшот runtime-экспортов', () => {
    expect(Object.keys(pwa).sort()).toMatchInlineSnapshot(`
      [
        "DEFAULT_BLOCKED_HEADERS",
        "DEFAULT_NETWORK_ONLY",
        "REQUEST_ID_PATTERN",
        "buildManifest",
        "buildServiceWorker",
        "classifyResponse",
        "computeBackoff",
        "createMemoryOfflineStore",
        "createOfflineQueue",
        "filterHeaders",
        "generateRequestId",
        "openIndexedDbOfflineStore",
        "openOfflineQueue",
        "parseRetryAfter",
      ]
    `);
  });

  it('экспортирует root, CLI-рецепт и package.json: произвольный deep-import не является контрактом', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { exports?: Record<string, unknown> };

    expect(manifest.exports).toEqual({
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
      './cli': {
        types: './dist/cli.d.ts',
        import: './dist/cli.js',
        default: './dist/cli.js',
      },
      './package.json': './package.json',
    });
  });
});
