// @vitest-environment node

import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler } from './index.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const PAGE = `
import { createElement } from 'react';

export default function Page(props) {
  return createElement('main', null, createElement('h1', null, props.title));
}

export function data() {
  return { title: 'SSR' };
}
`;

describe('SSR без window', () => {
  let tempRoot = '';
  let handler: ReturnType<typeof createPageHandler>;

  beforeAll(async () => {
    tempRoot = await createTempProject('render-react-node-');
    const buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, { 'page.js': PAGE });

    handler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: [{ route: '/', file: 'app/page.tsx' }],
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('рендерит страницу в node-окружении без DOM', async () => {
    expect(typeof window).toBe('undefined');

    const response = await handler(new Request('http://localhost/'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<main><h1>SSR</h1></main>');
  });
});
