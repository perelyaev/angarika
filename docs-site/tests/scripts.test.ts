import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HOST, DEFAULT_PORT, PROJECT_ROOT } from '../server.js';

interface PackageManifest {
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
}

const manifest = JSON.parse(
  readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'),
) as PackageManifest;

describe('docs-site scripts и структура', () => {
  it('build идёт строго pages:build → public → tsc', () => {
    const build = manifest.scripts?.build ?? '';

    const pages = build.indexOf('pages:build');
    const search = build.indexOf('search:index');
    const copy = build.indexOf('copy-public.mjs');
    const tsc = build.indexOf('tsc -p tsconfig.build.json');

    expect(pages).toBeGreaterThanOrEqual(0);
    expect(search).toBeGreaterThan(pages);
    expect(copy).toBeGreaterThan(search);
    expect(tsc).toBeGreaterThan(copy);
  });

  it('есть dev/start/pages:build/test/typecheck', () => {
    expect(manifest.scripts?.['pages:build']).toBe('angarika pages:build');
    expect(manifest.scripts?.dev).toContain('server.ts');
    expect(manifest.scripts?.start).toBe('node dist/server.js');
    expect(manifest.scripts?.test).toBe('vitest run');
    expect(manifest.scripts?.typecheck).toBe('tsc --noEmit');
  });

  it('зависимости: node, pwa, render-react, react, react-dom', () => {
    const dependencies = manifest.dependencies ?? {};

    for (const name of [
      '@angarika/node',
      '@angarika/pwa',
      '@angarika/render-react',
      'react',
      'react-dom',
    ]) {
      expect(dependencies[name], name).toBeDefined();
    }
  });

  it('страницы, layouts и статика на месте', () => {
    for (const path of [
      'app/layout.tsx',
      'app/page.md',
      'app/404/page.tsx',
      'app/docs/layout.tsx',
      'app/docs/getting-started/page.md',
      'app/docs/routing/page.md',
      'app/docs/queue/page.md',
      'app/docs/react/page.md',
      'app/docs/cli/page.md',
      'app/docs/deployment/page.md',
      'app/docs/faq/page.md',
      'app/docs/search/page.tsx',
      'app/offline/page.md',
      'scripts/search-index.mjs',
      'public/style.css',
      'public/icons/icon-192.png',
      'public/icons/icon-512.png',
      'server.ts',
      'tsconfig.build.json',
    ]) {
      expect(existsSync(join(PROJECT_ROOT, path)), path).toBe(true);
    }
  });

  it('слушает loopback:3002 по умолчанию', () => {
    expect(DEFAULT_PORT).toBe(3002);
    expect(DEFAULT_HOST).toBe('127.0.0.1');
  });
});
