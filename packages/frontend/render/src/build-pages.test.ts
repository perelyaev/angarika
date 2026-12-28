// @vitest-environment node

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPages, PAGE_MANIFEST_FILE, watchPages } from './build-pages.js';
import type { PageBuildManifest } from './build-pages.js';
import { PageBuildError } from './errors.js';
import { createPageHandler } from './index.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const PAGE = `
type Props = { name: string };

export default function Page({ name }: Props) {
  return <h1>{\`Привет, \${name}\`}</h1>;
}

export function data(): Props {
  return { name: 'мир' };
}
`;

const PRODUCT_PAGE = `
export default function Page({ id }: { id: string }) {
  return <p>{id}</p>;
}

export function data(ctx: { params: Record<string, string> }) {
  return { id: ctx.params.id };
}
`;

const ROOT_LAYOUT = `
export default function RootLayout({ children, pathname }: { children: unknown; pathname: string }) {
  return <html lang="ru"><body data-layout="root" data-pathname={pathname}>{children}</body></html>;
}
`;

const DOCS_LAYOUT = `
export default function DocsLayout({ children }: { children: unknown }) {
  return <section id="docs">{children}</section>;
}
`;

const MARKDOWN_PAGE = `# Документация

Текст с [ссылкой](./install.md).

## Раздел

\`\`\`ts
const ok = true;
\`\`\`
`;

describe('buildPages', () => {
  let tempRoot: string | undefined;

  afterEach(async () => {
    if (tempRoot !== undefined) await cleanupTempProject(tempRoot);
    tempRoot = undefined;
  });

  it('собирает TSX в JS, пишет manifest с hash и рендерит страницу', async () => {
    tempRoot = await createTempProject('render-build-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');

    await writeFileTree(root, { 'page.tsx': PAGE });

    const manifest = await buildPages({
      root,
      buildDir,
      pages: [{ route: '/', file: 'app/page.tsx' }],
    });

    expect(manifest.version).toBe(1);
    expect(manifest.generator).toBe('@angarika/render');
    expect(manifest.generatorVersion).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(manifest.hash).toMatch(/^[0-9a-f]{64}$/u);

    const entry = manifest.pages[0];
    expect(entry?.source).toBe('app/page.tsx');
    expect(entry?.file).toBe('page.tsx');
    expect(entry?.output).toBe('page.js');
    expect(entry?.kind).toBe('page');
    expect(entry?.route).toBe('/');
    expect(entry?.hash).toMatch(/^[0-9a-f]{64}$/u);

    const compiled = await readFile(join(buildDir, 'page.js'), 'utf8');
    // jsx: automatic — React в файле не импортируется, рантайм подставляется.
    expect(compiled).toContain('react/jsx-runtime');

    const manifestFile = JSON.parse(await readFile(join(buildDir, PAGE_MANIFEST_FILE), 'utf8')) as {
      readonly hash: string;
    };
    expect(manifestFile.hash).toBe(manifest.hash);

    const handler = createPageHandler({
      root,
      buildDir,
      pages: [{ route: '/', file: 'app/page.tsx' }],
    });
    const response = await handler(new Request('http://localhost/'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<h1>Привет, мир</h1>');
  });

  it('сохраняет [id] в зеркальном пути и даёт route в manifest', async () => {
    tempRoot = await createTempProject('render-build-dyn-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');

    await writeFileTree(root, { 'products/[id]/page.tsx': PRODUCT_PAGE });

    const manifest = await buildPages({
      root,
      buildDir,
      pages: [{ route: '/products/:id', file: 'app/products/[id]/page.tsx' }],
    });

    expect(manifest.pages[0]?.output).toBe('products/[id]/page.js');
    expect(manifest.pages[0]?.route).toBe('/products/:id');

    const handler = createPageHandler({
      root,
      buildDir,
      pages: [{ route: '/products/:id', file: 'app/products/[id]/page.tsx' }],
    });
    const response = await handler(new Request('http://localhost/products/777'));

    expect(await response.text()).toContain('<p>777</p>');
  });

  it('сортирует manifest по кодовым единицам, а не по locale', async () => {
    tempRoot = await createTempProject('render-build-sort-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');
    const simple = 'export default function Page() { return <p>ok</p>; }\n';

    await writeFileTree(root, {
      'z/page.tsx': simple,
      'ä/page.tsx': simple,
    });

    const manifest = await buildPages({
      root,
      buildDir,
      pages: [
        { route: '/ä', file: 'app/ä/page.tsx' },
        { route: '/z', file: 'app/z/page.tsx' },
      ],
    });

    // z (U+007A) < ä (U+00E4); localeCompare('sv')/('en') дают другой порядок.
    expect(manifest.pages.map((page) => page.route)).toEqual(['/z', '/ä']);
  });

  it('собирает layout и page.md: manifest kind/file, markdown-модуль без JSX', async () => {
    tempRoot = await createTempProject('render-build-md-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');

    await writeFileTree(root, {
      'layout.tsx': ROOT_LAYOUT,
      'docs/layout.tsx': DOCS_LAYOUT,
      'docs/page.md': MARKDOWN_PAGE,
    });

    const manifest = await buildPages({
      root,
      buildDir,
      pages: [{ route: '/docs', file: 'app/docs/page.md' }],
    });

    expect(manifest.pages.map((entry) => [entry.file, entry.output, entry.kind])).toEqual([
      ['docs/layout.tsx', 'docs/layout.js', 'layout'],
      ['docs/page.md', 'docs/page.js', 'markdown'],
      ['layout.tsx', 'layout.js', 'layout'],
    ]);
    expect(manifest.pages.find((entry) => entry.kind === 'markdown')?.route).toBe('/docs');

    for (const entry of manifest.pages) expect(entry.hash).toMatch(/^[0-9a-f]{64}$/u);

    const compiled = await readFile(join(buildDir, 'docs', 'page.js'), 'utf8');
    expect(compiled).toContain('export { html };');
    expect(compiled).toContain('export { title };');
    expect(compiled).toContain('"Документация"');
    expect(compiled).not.toContain('jsx-runtime');

    const handler = createPageHandler({
      root,
      buildDir,
      pages: [{ route: '/docs', file: 'app/docs/page.md' }],
    });
    const response = await handler(new Request('http://localhost/docs'));
    const html = await response.text();

    expect(response.status).toBe(200);
    // Markdown внутри layout: обёртка с обеих сторон, содержимое — из page.md.
    // React 19 сам добавляет <head> при рендере документа.
    expect(html).toMatch(
      /^<!doctype html>\n<html lang="ru">(?:<head>[\s\S]*?<\/head>)?<body data-layout="root" data-pathname="\/docs">/u,
    );
    expect(html).toContain('<section id="docs"><div><h1 id="документация">Документация</h1>');
    expect(html).toContain('<a href="./install.md">ссылкой</a>');
    expect(html).toContain('<pre><code class="hljs language-ts">');
    expect(html).toContain('<h2 id="раздел">Раздел</h2>');
  });

  it('собирает markdown без esbuild и без JSX-модулей', async () => {
    tempRoot = await createTempProject('render-build-md-only-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');
    await writeFileTree(root, { 'page.md': '# Только markdown\n' });

    const manifest = await buildPages({
      root,
      buildDir,
      loadEsbuild: () => Promise.reject(new Error('esbuild не нужен')),
    });

    expect(manifest.pages.map((entry) => entry.kind)).toEqual(['markdown']);
    await expect(readFile(join(buildDir, 'page.js'), 'utf8')).resolves.toContain(
      'export { html };',
    );
  });

  it('page.md + page.tsx в одном каталоге — ошибка с обоими путями', async () => {
    tempRoot = await createTempProject('render-build-conflict-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');
    await writeFileTree(root, {
      'docs/page.md': '# Docs\n',
      'docs/page.tsx': PAGE,
    });

    const promise = buildPages({ root, buildDir });

    await expect(promise).rejects.toBeInstanceOf(PageBuildError);
    await expect(promise).rejects.toThrow(/app\/docs\/page\.md/u);
    await expect(promise).rejects.toThrow(/app\/docs\/page\.tsx/u);
  });

  it('объясняет, что esbuild недоступен', async () => {
    tempRoot = await createTempProject('render-build-no-esbuild-');
    const root = join(tempRoot, 'app');
    const buildDir = join(tempRoot, '.angarika', 'pages');
    await writeFileTree(root, { 'page.tsx': PAGE });

    const promise = buildPages({
      root,
      buildDir,
      loadEsbuild: () => Promise.reject(new Error('Cannot find module esbuild')),
    });

    await expect(promise).rejects.toBeInstanceOf(PageBuildError);
    await expect(promise).rejects.toThrow(/esbuild недоступен/u);
  });
});

it('отклоняет buildDir, содержащий root или вложенный в него', async () => {
  const temp = await createTempProject('render-guard-');
  try {
    const root = join(temp, 'app');
    await writeFileTree(root, { 'page.tsx': PAGE });

    await expect(buildPages({ root, buildDir: temp })).rejects.toBeInstanceOf(PageBuildError);
    await expect(buildPages({ root, buildDir: join(root, 'out') })).rejects.toBeInstanceOf(
      PageBuildError,
    );
    await expect(readFile(join(root, 'page.tsx'), 'utf8')).resolves.toContain('Page');
  } finally {
    await cleanupTempProject(temp);
  }
});

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`не дождались: ${label}`);
}
describe('watchPages', () => {
  it('делает начальную сборку и пересобирает после изменения', async () => {
    const temp = await createTempProject('render-watch-');
    try {
      const root = join(temp, 'app');
      const buildDir = join(temp, 'pages');
      await writeFileTree(root, { 'page.tsx': PAGE });

      const controller = new AbortController();
      const builds: unknown[] = [];
      const errors: unknown[] = [];
      const done = watchPages({
        root,
        buildDir,
        signal: controller.signal,
        debounceMs: 20,
        onBuild: (manifest) => builds.push(manifest),
        onError: (error) => errors.push(error),
      });

      await waitUntil(() => builds.length === 1, 'начальная сборка');
      await writeFile(join(root, 'extra.tsx'), PAGE, 'utf8');
      await waitUntil(() => builds.length >= 2, 'пересборка после изменения');

      controller.abort();
      await done;
      expect(errors).toEqual([]);
      expect(builds.length).toBeGreaterThanOrEqual(2);
    } finally {
      await cleanupTempProject(temp);
    }
  });
});

describe('watchPages: ошибки и fallback', () => {
  it('ошибка сборки → onError, watcher переживает следующую правку', async () => {
    const temp = await createTempProject('render-watch-error-');
    try {
      const root = join(temp, 'app');
      const buildDir = join(temp, 'pages');
      await writeFileTree(root, { 'page.tsx': 'export default function broken( {' });

      const controller = new AbortController();
      const errors: unknown[] = [];
      let builds = 0;
      const done = watchPages({
        root,
        buildDir,
        signal: controller.signal,
        debounceMs: 20,
        onBuild: () => {
          builds += 1;
        },
        onError: (error) => errors.push(error),
      });

      await waitUntil(() => errors.length === 1, 'ошибка начальной сборки');
      await writeFile(join(root, 'page.tsx'), PAGE, 'utf8');
      await waitUntil(() => builds === 1, 'успешная пересборка после ошибки');

      controller.abort();
      await done;
    } finally {
      await cleanupTempProject(temp);
    }
  });

  it('fallback polling пересобирает при недоступном recursive watch', async () => {
    const temp = await createTempProject('render-watch-poll-');
    try {
      const root = join(temp, 'app');
      const buildDir = join(temp, 'pages');
      await writeFileTree(root, { 'page.tsx': PAGE });

      const controller = new AbortController();
      let builds = 0;
      const done = watchPages({
        root,
        buildDir,
        signal: controller.signal,
        debounceMs: 20,
        watchFactory: () => {
          throw new Error('recursive watch unsupported');
        },
        onBuild: () => {
          builds += 1;
        },
      });

      await waitUntil(() => builds === 1, 'начальная сборка');
      await writeFile(join(root, 'extra.tsx'), PAGE, 'utf8');
      await waitUntil(() => builds >= 2, 'polling-пересборка');

      controller.abort();
      await done;
    } finally {
      await cleanupTempProject(temp);
    }
  });
});

it('abort во время пересборки ждёт текущую сборку и завершается', async () => {
  const temp = await createTempProject('render-watch-abort-');
  try {
    const root = join(temp, 'app');
    const buildDir = join(temp, 'pages');
    await writeFileTree(root, { 'page.tsx': PAGE });

    const controller = new AbortController();
    let builds = 0;
    let loads = 0;
    const done = watchPages({
      root,
      buildDir,
      signal: controller.signal,
      debounceMs: 20,
      loadEsbuild: async () => {
        loads += 1;
        const current = loads;
        const real = await import('esbuild');
        return {
          build: async (options: Parameters<typeof real.build>[0]) => {
            if (current > 1) await new Promise((resolve) => setTimeout(resolve, 80));
            return real.build(options);
          },
        };
      },
      onBuild: () => {
        builds += 1;
      },
    });

    await waitUntil(() => builds === 1, 'начальная сборка');
    await writeFile(join(root, 'extra.tsx'), PAGE, 'utf8');
    await waitUntil(() => loads >= 2, 'пересборка началась');
    controller.abort();
    await done;
    expect(builds).toBe(2);
  } finally {
    await cleanupTempProject(temp);
  }
});

describe('watchPages: markdown', () => {
  it('пересобирает page.md и layout.tsx', async () => {
    const temp = await createTempProject('render-watch-md-');
    try {
      const root = join(temp, 'app');
      const buildDir = join(temp, 'pages');
      await writeFileTree(root, { 'page.tsx': PAGE });

      const controller = new AbortController();
      const errors: unknown[] = [];
      const manifests: PageBuildManifest[] = [];
      const done = watchPages({
        root,
        buildDir,
        signal: controller.signal,
        debounceMs: 20,
        onBuild: (manifest) => manifests.push(manifest),
        onError: (error) => errors.push(error),
      });

      await waitUntil(() => manifests.length === 1, 'начальная сборка');
      await writeFileTree(root, { 'docs/page.md': '# Docs\n', 'layout.tsx': ROOT_LAYOUT });
      await waitUntil(
        () => manifests.length >= 2 || errors.length > 0,
        'пересборка markdown и layout',
      );
      expect(errors).toEqual([]);

      const latest = manifests[manifests.length - 1];
      expect(latest?.pages.some((entry) => entry.kind === 'markdown')).toBe(true);
      expect(latest?.pages.some((entry) => entry.kind === 'layout')).toBe(true);

      controller.abort();
      await done;
      expect(errors).toEqual([]);
    } finally {
      await cleanupTempProject(temp);
    }
  });
});
