import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderStaticPages, writeStaticPages } from './static.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const PAGES = [
  { path: '/', file: 'page.tsx' },
  { path: '/about', file: 'about/page.tsx' },
  { path: '/docs', file: 'docs/page.md' },
  { path: '/users/:id', file: 'users/[id]/page.tsx' },
  { path: '/files/*', file: 'files/[...slug]/page.tsx' },
  { path: '/broken', file: 'broken/page.tsx' },
];

const ROOT_LAYOUT = `
import { createElement } from 'react';

export default function Root(props) {
  return createElement('html', null, [
    createElement('head', { key: 'h' }, createElement('title', null, 'SSG')),
    createElement('body', { key: 'b' }, props.children),
  ]);
}
`;

const ABOUT_PAGE = `
import { createElement } from 'react';

export default function About() {
  return createElement('main', null, 'about page');
}
`;

const MARKDOWN_PAGE = `export const html = '<h1>Docs</h1><p>hello</p>';\nexport const title = 'Docs';\n`;

const BROKEN_PAGE = `export const nothing = 1;\n`;

const POST_PAGE = `
import { createElement } from 'react';

export function generateStaticParams() {
  return [{ id: '1' }, { id: 'two' }];
}

export function data(context) {
  return { id: context.params.id };
}

export default function Post(props) {
  return createElement('article', null, props.id);
}
`;

const BAD_PARAMS_PAGE = `
export function generateStaticParams() {
  return [{ id: '..' }];
}
export default function Page() { return null; }
`;

const CATCH_ALL_PAGE = `
import { createElement } from 'react';
export function generateStaticParams() {
  return [{ '*': 'a/b' }, { '*': '' }];
}
export default function Page() { return createElement('p', null, 'catch'); }
`;

const QUERY_PARAM_PAGE = `
export function generateStaticParams() {
  return [{ id: 'a?b' }, { id: 'a#b' }, { id: 'a*b' }];
}
export default function Page() { return null; }
`;

const DUPLICATE_PAGE = `
export function generateStaticParams() {
  return [{ id: '1' }, { id: '1' }];
}
export default function Page() { return null; }
`;

describe('renderStaticPages', () => {
  let tempRoot = '';
  let buildDir = '';

  beforeAll(async () => {
    tempRoot = await createTempProject();
    buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, {
      'layout.js': ROOT_LAYOUT,
      'page.js': `import { createElement } from 'react';\nexport default function Home() { return createElement('h1', null, 'home'); }\n`,
      'about/page.js': ABOUT_PAGE,
      'docs/page.js': MARKDOWN_PAGE,
      'users/[id]/page.js': `export default function User() { return null; }\n`,
      'files/[...slug]/page.js': `export default function Files() { return null; }\n`,
      'broken/page.js': BROKEN_PAGE,
      'posts/[id]/page.js': POST_PAGE,
      'bad/[id]/page.js': BAD_PARAMS_PAGE,
      'files2/[...slug]/page.js': CATCH_ALL_PAGE,
      'q/[id]/page.js': QUERY_PARAM_PAGE,
      'dup/[id]/page.js': DUPLICATE_PAGE,
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('рендерит статические страницы в layout и пропускает динамические', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES.filter((page) => page.path !== '/broken'),
    });

    expect(results.map((result) => result.path)).toEqual(['/', '/about', '/docs']);
    expect(results[0]?.file).toBe('index.html');
    expect(results[1]?.file).toBe('about/index.html');
    expect(results[1]?.html).toContain('<main>about page</main>');
    expect(results[1]?.html.startsWith('<!doctype html>')).toBe(true);
    expect(results[2]?.html).toContain('<h1>Docs</h1>');
  });

  it('падает на странице без default и html', async () => {
    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [{ path: '/broken', file: 'broken/page.tsx' }],
      }),
    ).rejects.toThrow(/не экспортирует/u);
  });

  it('сообщает о динамических маршрутах и умеет падать strict', async () => {
    const skipped: { path: string; file: string; reason: string }[] = [];
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ path: '/users/:id', file: 'users/[id]/page.tsx' }],
      onSkip: (info) => skipped.push(info),
    });
    expect(results).toEqual([]);
    expect(skipped).toEqual([
      { path: '/users/:id', file: 'users/[id]/page.tsx', reason: 'dynamic' },
    ]);

    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [{ path: '/users/:id', file: 'users/[id]/page.tsx' }],
        strict: true,
      }),
    ).rejects.toThrow(/generateStaticParams/u);
  });

  it('раскрывает generateStaticParams и передаёт params в data()', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ path: '/posts/:id', file: 'posts/[id]/page.tsx' }],
    });

    expect(results.map((result) => result.path)).toEqual(['/posts/1', '/posts/two']);
    expect(results.map((result) => result.file)).toEqual([
      'posts/1/index.html',
      'posts/two/index.html',
    ]);
    expect(results[0]?.html).toContain('<article>1</article>');
    expect(results[1]?.html).toContain('<article>two</article>');
  });

  it('отклоняет небезопасные params из generateStaticParams', async () => {
    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [{ path: '/bad/:id', file: 'bad/[id]/page.tsx' }],
      }),
    ).rejects.toThrow(/небезопасен/u);
  });

  it('раскрывает wildcard generateStaticParams, включая пустой остаток', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ path: '/files2/*', file: 'files2/[...slug]/page.tsx' }],
    });

    expect(results.map((result) => result.path)).toEqual(['/files2/a/b', '/files2']);
    expect(results.map((result) => result.file)).toEqual([
      'files2/a/b/index.html',
      'files2/index.html',
    ]);
  });

  it('кодирует ?/# в динамических сегментах', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ path: '/q/:id', file: 'q/[id]/page.tsx' }],
    });

    expect(results.map((result) => result.path)).toEqual(['/q/a%3Fb', '/q/a%23b', '/q/a%2Ab']);
    expect(results.map((result) => result.file)).toEqual([
      'q/a%3Fb/index.html',
      'q/a%23b/index.html',
      'q/a%2Ab/index.html',
    ]);
  });

  it('отклоняет дубликаты путей из generateStaticParams', async () => {
    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [{ path: '/dup/:id', file: 'dup/[id]/page.tsx' }],
      }),
    ).rejects.toThrow(/дубликат пути/u);
  });

  it('срезает префикс src/app у файла', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'src', 'app'),
      buildDir,
      pages: [{ path: '/about', file: 'src/app/about/page.tsx' }],
    });
    expect(results[0]?.file).toBe('about/index.html');
  });

  it('пишет файлы в outDir', async () => {
    const results = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ path: '/about', file: 'about/page.tsx' }],
    });
    const outDir = join(tempRoot, 'out');
    const written = await writeStaticPages(results, outDir);

    expect(written).toHaveLength(1);
    await expect(readFile(join(outDir, 'about', 'index.html'), 'utf8')).resolves.toContain(
      'about page',
    );
  });

  it('не пишет за пределы outDir', async () => {
    await expect(
      writeStaticPages(
        [{ path: '/../../escaped', file: '../../escaped/index.html', html: '<p>x</p>' }],
        join(tempRoot, 'out'),
      ),
    ).rejects.toThrow(/за пределы outDir/u);
  });

  it('прерывает data() по таймауту', async () => {
    await writeFileTree(buildDir, {
      'slow/page.js':
        'export async function data() { await new Promise((r) => setTimeout(r, 200)); return {}; }\n' +
        'export default function Slow() { return null; }\n',
    });

    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [{ path: '/slow', file: 'slow/page.tsx' }],
        dataTimeoutMs: 20,
      }),
    ).rejects.toThrow(/не завершилась/u);
  });

  it('отклоняет невалидный origin и renderer', async () => {
    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [],
        origin: 'not a url',
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      renderStaticPages({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: [],
        renderer: {} as never,
      }),
    ).rejects.toThrow(TypeError);
  });

  it('мержит metadata layout в SSG', async () => {
    const dir = join(tempRoot, 'layout-meta-pages');
    await writeFileTree(dir, {
      'layout-meta/layout.js':
        "import { createElement } from 'react';" +
        "export const metadata = { title: 'Layout T', description: 'Layout D' };" +
        "export default function Layout({ children }) { return createElement('div', null, children); }\n",
      'layout-meta/page.js':
        "import { createElement } from 'react';" +
        "export const metadata = { title: 'Page T' };" +
        "export default function Page() { return createElement('p', null, 'page'); }\n",
    });

    const [result] = await renderStaticPages({
      root: join(tempRoot, 'app'),
      buildDir: dir,
      pages: [{ path: '/lm', file: 'layout-meta/page.js' }],
    });

    expect(result?.html).toContain('<title>Page T</title>');
    expect(result?.html).toContain('<meta name="description" content="Layout D">');
  });
});
