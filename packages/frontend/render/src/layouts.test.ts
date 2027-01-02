import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler, type PageDebugInfo } from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const ROOT_LAYOUT = `
import { createElement } from 'react';

export default function RootLayout({ children, pathname }) {
  return createElement('html', { lang: 'ru' },
    createElement('head', null, createElement('title', null, 'site')),
    createElement('body', null,
      createElement('nav', { 'data-pathname': pathname }, 'nav'),
      children));
}
`;

const DOCS_LAYOUT = `
import { createElement } from 'react';

export default function DocsLayout({ children, pathname }) {
  return createElement('section', { id: 'docs', 'data-pathname': pathname }, children);
}
`;

const HTML_LAYOUT = `
import { createElement } from 'react';

export default function HtmlLayout({ children }) {
  return createElement('html', null, createElement('body', null, children));
}
`;

/**
 * Layout, который падает при рендере. Проверяет, что ошибка не утекает в
 * HTML и что handler отдаёт 500, а не пустой ответ или стек.
 */
const THROWING_LAYOUT = `
import { createElement } from 'react';

export default function ThrowingLayout() {
  throw new Error('LAYOUT-SECRET');
}
`;

const PAGE = `
import { createElement } from 'react';

export default function Page() {
  return createElement('h1', null, 'Getting started');
}
`;

const MARKDOWN_NO_TITLE = `
const html = "<h1 id=\\"docs\\">Docs</h1>\\n<p>Текст</p>";
export { html };
`;

const MARKDOWN_WITH_TITLE = `
const html = "<h1 id=\\"a-b\\">A &amp; B</h1>";
const title = "A & B <x>";
export { html };
export { title };
`;

const LAYOUT_PAGES: readonly PageRoute[] = [
  { route: '/docs/getting-started', file: 'app/docs/getting-started/page.tsx' },
  { route: '/docs/md', file: 'app/docs/md/page.md' },
  { route: '/plain', file: 'app/plain/page.tsx' },
];

describe('layouts и markdown в handler', () => {
  let tempRoot = '';
  let withLayouts: ReturnType<typeof createPageHandler>;
  let withoutLayouts: ReturnType<typeof createPageHandler>;
  let nestedHtml: ReturnType<typeof createPageHandler>;
  let nestedHtmlWithoutRoot: ReturnType<typeof createPageHandler>;
  let throwingLayout: ReturnType<typeof createPageHandler>;
  let layoutErrors: unknown[] = [];
  let debug: PageDebugInfo[] = [];

  beforeAll(async () => {
    tempRoot = await createTempProject('render-layouts-');

    const layoutsDir = join(tempRoot, 'layouts');
    await writeFileTree(layoutsDir, {
      'layout.js': ROOT_LAYOUT,
      'docs/layout.js': DOCS_LAYOUT,
      'docs/getting-started/page.js': PAGE,
      'docs/md/page.js': MARKDOWN_NO_TITLE,
      'plain/page.js': PAGE,
    });

    withLayouts = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: layoutsDir,
      pages: LAYOUT_PAGES,
      debug: (info) => debug.push(info),
    });

    const plainDir = join(tempRoot, 'plain-build');
    await writeFileTree(plainDir, {
      'plain/page.js': PAGE,
      'md/page.js': MARKDOWN_NO_TITLE,
      'title/page.js': MARKDOWN_WITH_TITLE,
    });

    withoutLayouts = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: plainDir,
      pages: [
        { route: '/plain', file: 'app/plain/page.tsx' },
        { route: '/md', file: 'app/md/page.md' },
        { route: '/title', file: 'app/title/page.md' },
      ],
      debug: (info) => debug.push(info),
    });

    const nestedDir = join(tempRoot, 'nested-html');
    await writeFileTree(nestedDir, {
      'layout.js': ROOT_LAYOUT,
      'docs/layout.js': HTML_LAYOUT,
      'docs/page.js': PAGE,
    });
    nestedHtml = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: nestedDir,
      pages: [{ route: '/docs', file: 'app/docs/page.tsx' }],
    });

    const orphanHtmlDir = join(tempRoot, 'nested-html-no-root');
    await writeFileTree(orphanHtmlDir, {
      'docs/layout.js': HTML_LAYOUT,
      'docs/page.js': PAGE,
    });
    nestedHtmlWithoutRoot = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: orphanHtmlDir,
      pages: [{ route: '/docs', file: 'app/docs/page.tsx' }],
    });

    const throwingDir = join(tempRoot, 'throwing-layout');
    await writeFileTree(throwingDir, {
      'layout.js': THROWING_LAYOUT,
      'page/page.js': PAGE,
    });
    throwingLayout = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: throwingDir,
      pages: [{ route: '/page', file: 'app/page/page.tsx' }],
      onError: (error) => {
        layoutErrors.push(error);
      },
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('оборачивает страницу root → nested layout и передаёт pathname', async () => {
    const response = await withLayouts(new Request('http://localhost/docs/getting-started'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toMatch(/^<!doctype html>\n<html lang="ru">/u);
    expect(html).toContain(
      '<nav data-pathname="/docs/getting-started">nav</nav>' +
        '<section id="docs" data-pathname="/docs/getting-started"><h1>Getting started</h1></section>',
    );
    // Root layout снаружи, nested — внутри него.
    expect(html.indexOf('<nav')).toBeLessThan(html.indexOf('<section id="docs"'));
    expect(html.indexOf('<section id="docs"')).toBeLessThan(html.indexOf('<h1>'));
  });

  it('отдаёт 404, если есть только layout без page', async () => {
    const response = await withLayouts(new Request('http://localhost/docs/only-layout'));

    expect(response.status).toBe(404);
  });

  it('рендерит markdown-html внутрь layout (nav присутствует)', async () => {
    const response = await withLayouts(new Request('http://localhost/docs/md'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<nav data-pathname="/docs/md">nav</nav>');
    expect(html).toContain(
      '<section id="docs" data-pathname="/docs/md"><div><h1 id="docs">Docs</h1>',
    );
    expect(html).toContain('</div></section>');
    expect(html).not.toContain('<title>Docs</title>');
  });

  it('без root layout оборачивает в default shell и экранирует title', async () => {
    const response = await withoutLayouts(new Request('http://localhost/title'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toMatch(/^<!doctype html>\n<html><head><meta charset="utf-8">/u);
    expect(html).toContain('<title>A &amp; B &lt;x&gt;</title>');
    expect(html).toContain('<div><h1 id="a-b">A &amp; B</h1></div>');
  });

  it('без root layout и без title берёт имя страницы из pathname', async () => {
    const response = await withoutLayouts(new Request('http://localhost/md'));
    const html = await response.text();

    expect(html).toContain('<title>md</title>');
    expect(html).toContain('<h1 id="docs">Docs</h1>');
  });

  it('работает без layout: страница — фрагмент в default shell', async () => {
    const response = await withoutLayouts(new Request('http://localhost/plain'));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<title>plain</title>');
    expect(html).toContain('<h1>Getting started</h1>');
  });

  it('500, если вложенный layout вернул <html> внутри обёртки', async () => {
    const response = await nestedHtml(new Request('http://localhost/docs'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain('layout вернул <html> внутри обёртки');
    expect(body).not.toContain('at ');
  });

  it('500, если <html> вернул layout без корневого layout', async () => {
    const response = await nestedHtmlWithoutRoot(new Request('http://localhost/docs'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain('layout вернул <html> внутри обёртки');
    expect(body).toContain('app/layout.tsx');
  });

  it('500 без утечки текста, если layout падает при рендере', async () => {
    layoutErrors = [];
    const response = await throwingLayout(new Request('http://localhost/page'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).not.toContain('LAYOUT-SECRET');
    expect(body).not.toContain('at ');
    // Диагностика уходит в onError, а не в тело ответа.
    expect(layoutErrors).toHaveLength(1);
    expect(String(layoutErrors[0])).toContain('LAYOUT-SECRET');
  });

  it('debug сообщает цепочку layout и markdown/title', async () => {
    debug = [];
    await withoutLayouts(new Request('http://localhost/md'));
    await withLayouts(new Request('http://localhost/docs/getting-started'));

    expect(debug).toEqual([
      {
        pathname: '/md',
        page: 'app/md/page.md',
        markdown: true,
        layouts: [],
      },
      {
        pathname: '/docs/getting-started',
        page: 'app/docs/getting-started/page.tsx',
        markdown: false,
        layouts: ['layout.js', 'docs/layout.js'],
      },
    ]);
  });
});

it('html-фенс с <html> в page.md не триггерит вложенный <html>', async () => {
  const temp = await createTempProject('render-html-fence-');
  try {
    const buildDir = join(temp, 'pages');
    await writeFileTree(buildDir, {
      'layout.js': ROOT_LAYOUT,
      'html-fence/page.js':
        'const html = \'<pre><code class="hljs language-html">' +
        "&lt;html&gt;&lt;body&gt;x&lt;/body&gt;&lt;/html&gt;</code></pre>';\n" +
        'export { html };\n',
    });
    const handler = createPageHandler({
      root: join(temp, 'app'),
      buildDir,
      pages: [{ route: '/html-fence', file: 'app/html-fence/page.md' }],
    });

    const response = await handler(new Request('http://localhost/html-fence'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('&lt;html&gt;');
  } finally {
    await cleanupTempProject(temp);
  }
});
