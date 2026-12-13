import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler, type PageDebugInfo } from './index.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const ROOT_LAYOUT = `
import { createElement } from 'react';

export default function RootLayout({ children, pathname }) {
  return createElement('html', { lang: 'ru' },
    createElement('body', null,
      createElement('nav', { 'data-pathname': pathname }, 'nav'),
      children));
}
`;

const KNOWN_PAGE = `
import { createElement } from 'react';

export default function Page() {
  return createElement('h1', null, 'Известная страница');
}
`;

const NOT_FOUND_PAGE = `
import { createElement } from 'react';

export default function NotFound() {
  return createElement('main', { id: 'not-found' },
    createElement('h1', null, 'Страница не найдена'));
}
`;

describe('createPageHandler: notFound', () => {
  let tempRoot = '';
  let handler: ReturnType<typeof createPageHandler>;
  let withoutNotFound: ReturnType<typeof createPageHandler>;
  let brokenNotFound: ReturnType<typeof createPageHandler>;
  let debug: PageDebugInfo[] = [];

  beforeAll(async () => {
    tempRoot = await createTempProject('render-react-not-found-');
    const buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, {
      'layout.js': ROOT_LAYOUT,
      'known/page.js': KNOWN_PAGE,
      '404/page.js': NOT_FOUND_PAGE,
    });

    const common = {
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ route: '/known', file: 'app/known/page.tsx' }],
    };

    handler = createPageHandler({
      ...common,
      notFound: { route: '/404', file: 'app/404/page.tsx' },
      debug: (info) => debug.push(info),
    });
    withoutNotFound = createPageHandler(common);
    brokenNotFound = createPageHandler({
      ...common,
      notFound: { route: '/404', file: 'app/missing/page.tsx' },
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('рендерит notFound в layout-цепочке с status 404', async () => {
    const response = await handler(new Request('http://localhost/no-such-page'));
    const html = await response.text();

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(html).toMatch(/^<!doctype html>\n<html lang="ru">/u);
    expect(html).toContain('<nav data-pathname="/no-such-page">nav</nav>');
    expect(html).toContain('<main id="not-found"><h1>Страница не найдена</h1></main>');
  });

  it('не влияет на найденные страницы', async () => {
    const response = await handler(new Request('http://localhost/known'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<h1>Известная страница</h1>');
  });

  it('notFound не рекурсирует: собственный route тоже 404', async () => {
    debug = [];
    const response = await handler(new Request('http://localhost/404'));

    expect(response.status).toBe(404);
    expect(await response.text()).toContain('Страница не найдена');
    expect(debug).toHaveLength(1);
    expect(debug[0]).toMatchObject({
      pathname: '/404',
      page: 'app/404/page.tsx',
      layouts: ['layout.js'],
    });
  });

  it('без notFound сохраняет текстовый 404', async () => {
    const response = await withoutNotFound(new Request('http://localhost/no-such-page'));

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe('Страница не найдена');
  });

  it('битый notFound отдаёт 500 с подсказкой о сборке, а не цикл 404', async () => {
    const response = await brokenNotFound(new Request('http://localhost/no-such-page'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain('запустите сборку страниц');
  });
});
