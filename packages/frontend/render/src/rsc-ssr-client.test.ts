// @vitest-environment node
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPages } from './build-pages.js';
import { createPageHandler, disposeRscPool } from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const LAYOUT =
  "import { createElement } from 'react';\n" +
  'export default function Layout({ children }) {\n' +
  "  return createElement('html', null, createElement('body', null, children));\n" +
  '}\n';

const COUNTER =
  "'use client';\n" +
  "import { createElement, useState } from 'react';\n" +
  'export default function Counter() {\n' +
  "  const [n] = useState(2);\n" +
  "  return createElement('button', null, 'counter:' + String(n));\n" +
  '}\n';

const PAGE =
  "import { createElement } from 'react';\n" +
  "import Counter from './counter.js';\n" +
  'export default function Page() {\n' +
  "  return createElement('main', null, createElement(Counter));\n" +
  '}\n';

const PAGES: readonly PageRoute[] = [{ route: '/', file: 'app/page.tsx' }];

describe('RSC-страница: SSR клиентского компонента', () => {
  let tempRoot: string;
  let handler: ReturnType<typeof createPageHandler>;

  beforeAll(async () => {
    tempRoot = await createTempProject();
    const app = join(tempRoot, 'app');
    await writeFileTree(app, {
      'layout.tsx': LAYOUT,
      'page.tsx': PAGE,
      'counter.tsx': COUNTER,
    });
    const buildDir = join(tempRoot, 'pages');
    await buildPages({
      root: app,
      buildDir,
      clientDir: join(tempRoot, 'public/client'),
      pages: PAGES,
    });
    handler = createPageHandler({
      root: app,
      buildDir,
      pages: PAGES,
      rsc: true,
    });
  });

  afterAll(async () => {
    disposeRscPool();
    await cleanupTempProject(tempRoot);
  });

  it('начальный HTML содержит SSR-разметку и hydration-маркер', async () => {
    const response = await handler(new Request('http://localhost/'));
    const html = await response.text();

    expect(response.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('counter:2');
    expect(html).toContain('data-client-hydrate="1"');
    expect(html).toContain('data-client-module="counter"');
  });
});
