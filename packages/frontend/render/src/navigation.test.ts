// @vitest-environment node
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler, NAVIGATION_HEADER } from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const ROOT_LAYOUT =
  "import { createElement } from 'react';\n" +
  'export async function data(ctx) {\n' +
  '  const tab = Array.isArray(ctx.query.tab) ? ctx.query.tab[0] : ctx.query.tab;\n' +
  "  return { nav: 'nav:' + (tab ?? 'none') };\n" +
  '}\n' +
  'export default function Layout({ children, nav }) {\n' +
  "  return createElement('html', null, [\n" +
  "    createElement('head', { key: 'head' }, createElement('title', null, 'Layout title')),\n" +
  "    createElement('body', { key: 'body' }, [\n" +
  "      createElement('header', { key: 'h' }, String(nav)),\n" +
  '      children,\n' +
  '    ]),\n' +
  '  ]);\n' +
  '}\n';

const PAGE =
  "import { createElement } from 'react';\n" +
  'export const metadata = { title: "About page" };\n' +
  'export default function Page({ name }) {\n' +
  "  return createElement('p', null, String(name));\n" +
  '}\n' +
  'export async function data() {\n' +
  "  return { name: 'page-props' };\n" +
  '}\n';

const MD_PAGE = 'export const html = "<p>markdown</p>";\n';

const PAGES: readonly PageRoute[] = [
  { route: '/about', file: 'app/about/page.tsx' },
  { route: '/docs', file: 'app/docs/page.md' },
];

describe('клиентская навигация', () => {
  let tempRoot: string;
  let handler: ReturnType<typeof createPageHandler>;

  beforeAll(async () => {
    tempRoot = await createTempProject();
    const buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, {
      'layout.js': ROOT_LAYOUT,
      'about/page.js': PAGE,
      'docs/page.js': MD_PAGE,
    });
    handler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('отдаёт фрагмент с layout-данными по заголовку навигации', async () => {
    const response = await handler(
      new Request('http://localhost/about?tab=settings', {
        headers: { [NAVIGATION_HEADER]: '1' },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = (await response.json()) as {
      ok: boolean;
      data: { pathname: string; html: string; title?: string };
    };

    expect(body.ok).toBe(true);
    expect(body.data.pathname).toBe('/about');
    expect(body.data.title).toBe('Layout title');
    expect(body.data.html).toContain('nav:settings');
    expect(body.data.html).toContain('page-props');
    expect(body.data.html).not.toContain('<!doctype');
  });

  it('без заголовка отдаёт обычный HTML', async () => {
    const response = await handler(new Request('http://localhost/about'));
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('<!doctype html>');
  });

  it('markdown-страница отдаётся фрагментом', async () => {
    const response = await handler(
      new Request('http://localhost/docs', { headers: { [NAVIGATION_HEADER]: '1' } }),
    );
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = (await response.json()) as {
      data: { html: string; document: boolean; title: string };
    };
    expect(body.data.document).toBe(false);
    expect(body.data.title).toBe('Layout title');
    expect(body.data.html).toContain('markdown');
    expect(body.data.html).toContain('nav:none');
  });

  it('отклоняет навигацию с чужого origin', async () => {
    const response = await handler(
      new Request('http://localhost/about', {
        headers: { [NAVIGATION_HEADER]: '1', origin: 'https://evil.example' },
      }),
    );
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('перечисляет клиентские placeholders в payload', async () => {
    const body = (await (
      await handler(
        new Request('http://localhost/about', { headers: { [NAVIGATION_HEADER]: '1' } }),
      )
    ).json()) as {
      data: { client?: { modules: readonly { id: string; export?: string; props: unknown }[] } };
    };

    expect(body.data.client).toBeDefined();
    expect(Array.isArray(body.data.client?.modules)).toBe(true);
    expect(Array.isArray((body.data as { head?: unknown }).head)).toBe(true);
  });
});
