// @vitest-environment node
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import { createFromReadableStream } from 'react-server-dom-webpack/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler, disposeRscPool, RSC_HEADER } from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const PAGE =
  "import { createElement } from 'react';\n" +
  "export const metadata = { title: 'RSC page' };\n" +
  'export default function Page({ name }) {\n' +
  "  return createElement('p', null, 'rsc:' + String(name));\n" +
  '}\n' +
  'export async function data() {\n' +
  "  return { name: 'payload' };\n" +
  '}\n';

const LAYOUT =
  "import { createElement } from 'react';\n" +
  'export default function Layout({ children }) {\n' +
  "  return createElement('div', { 'data-layout': 'rsc' }, children);\n" +
  '}\n';

const CLIENT_PAGE =
  "import { createElement } from 'react';\n" +
  "import Counter from './counter.js';\n" +
  'export default function Page() {\n' +
  "  return createElement('main', null, createElement(Counter, { start: 2 }));\n" +
  '}\n';

const CLIENT_PROXY =
  "import { createElement } from 'react';\n" +
  'export default function CounterProxy(props) {\n' +
  "  return createElement('div', {\n" +
  "    'data-client-module': 'widgets/counter',\n" +
  "    'data-client-props': JSON.stringify(props),\n" +
  '  });\n' +
  '}\n';

const PAGES: readonly PageRoute[] = [
  { route: '/rsc', file: 'app/rsc/page.tsx' },
  { route: '/client', file: 'app/client/page.tsx' },
];

describe('RSC payload', () => {
  let tempRoot: string;
  let handler: ReturnType<typeof createPageHandler>;

  afterAll(() => {
    disposeRscPool();
  });

  beforeAll(async () => {
    tempRoot = await createTempProject();
    const buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, {
      'layout.js': LAYOUT,
      'rsc/page.js': PAGE,
      // Обычная сборка намеренно падает: RSC обязан взять __rsc-вариант.
      'client/page.js': "throw new Error('normal client page used');\n",
      '__rsc/client/page.js': CLIENT_PAGE,
      '__rsc/client/counter.js': CLIENT_PROXY,
    });
    handler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      rsc: true,
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('отдаёт Flight payload и парсится клиентом', async () => {
    const response = await handler(
      new Request('http://localhost/rsc', { headers: { [RSC_HEADER]: '1' } }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/x-component');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const payload = await response.text();
    expect(payload).not.toContain('<!doctype');
    expect(payload.length).toBeGreaterThan(0);

    const stream = new Response(payload).body;
    if (stream === null) throw new Error('ожидался поток payload');
    const element = await createFromReadableStream(stream, {
      serverConsumerManifest: {
        moduleMap: {},
        serverModuleMap: {},
        moduleLoading: {},
      },
    });
    const html = renderToString(element);
    expect(html).toContain('rsc:payload');
    expect(html).toContain('data-layout="rsc"');
  });

  it('берёт RSC-сборку с placeholder для клиентского модуля', async () => {
    const response = await handler(
      new Request('http://localhost/client', { headers: { [RSC_HEADER]: '1' } }),
    );
    const payload = await response.text();
    const stream = new Response(payload).body;
    if (stream === null) throw new Error('ожидался поток payload');
    const element = await createFromReadableStream(stream, {
      serverConsumerManifest: {
        moduleMap: {},
        serverModuleMap: {},
        moduleLoading: {},
      },
    });
    const html = renderToString(element);
    expect(html).toContain('data-client-module="widgets/counter"');
  });

  it('без флага rsc обычный HTML', async () => {
    const response = await handler(new Request('http://localhost/rsc'));
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('rscSkipRootLayout не включает корневой layout в payload', async () => {
    const skipHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: join(tempRoot, 'pages'),
      pages: PAGES,
      rsc: true,
      rscSkipRootLayout: true,
    });

    const response = await skipHandler(
      new Request('http://localhost/rsc', { headers: { [RSC_HEADER]: '1' } }),
    );
    const payload = await response.text();
    const stream = new Response(payload).body;
    if (stream === null) throw new Error('ожидался поток payload');
    const element = await createFromReadableStream(stream, {
      serverConsumerManifest: {
        moduleMap: {},
        serverModuleMap: {},
        moduleLoading: {},
      },
    });
    const html = renderToString(element);

    expect(html).toContain('rsc:payload');
    expect(html).not.toContain('data-layout="rsc"');
  });
});
