import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPages, type PageBuildManifest } from '@angarika/render-react/build-pages';
import { PROJECT_ROOT } from '../server.js';

/**
 * Сборка реального `app/` docs-site: 8 docs-разделов + индекс `/docs` + лендинг +
 * офлайн-страница = 11 контентных, плюс 404 и два layout'а. Маршруты здесь не нужны — их даёт CLI pages:build
 * в server-тесте; проверяем содержимое и manifest kinds.
 */
describe('docs-site build', () => {
  let buildDir = '';
  let manifest: PageBuildManifest;

  beforeAll(async () => {
    const base = join(PROJECT_ROOT, '.tmp-tests');
    await mkdir(base, { recursive: true });
    buildDir = await mkdtemp(join(base, 'build-'));
    manifest = await buildPages({ root: join(PROJECT_ROOT, 'app'), buildDir });
  });

  afterAll(async () => {
    if (buildDir !== '') await rm(buildDir, { recursive: true, force: true });
  });

  it('собирает 11 контентных страниц и кастомную 404', () => {
    const pages = manifest.pages.filter(
      (entry) => entry.kind === 'page' || entry.kind === 'markdown',
    );
    const content = pages.filter((entry) => entry.file !== '404/page.tsx');

    expect(content).toHaveLength(11);
    expect(pages.map((entry) => entry.file)).toContain('404/page.tsx');

    expect(content.map((entry) => entry.file).sort()).toEqual([
      'docs/cli/page.md',
      'docs/deployment/page.md',
      'docs/faq/page.md',
      'docs/getting-started/page.md',
      'docs/page.md',
      'docs/queue/page.md',
      'docs/react/page.md',
      'docs/routing/page.md',
      'docs/search/page.tsx',
      'offline/page.md',
      'page.md',
    ]);
  });

  it('помечает layout и вспомогательный модуль отдельными kind', () => {
    const byFile = new Map(manifest.pages.map((entry) => [entry.file, entry]));

    expect(byFile.get('layout.tsx')?.kind).toBe('layout');
    expect(byFile.get('docs/layout.tsx')?.kind).toBe('layout');
    expect(byFile.get('nav.ts')?.kind).toBe('module');
    expect(byFile.get('page.md')?.kind).toBe('markdown');
  });

  it('пишет markdown-модули без JSX и с html/title', async () => {
    const compiled = await readFile(join(buildDir, 'docs', 'getting-started', 'page.js'), 'utf8');

    expect(compiled).toContain('export { html };');
    expect(compiled).toContain('export { title };');
    expect(compiled).not.toContain('jsx-runtime');
  });
});
