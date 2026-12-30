import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageHandler } from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const ACTION_PAGE = `
import { createElement } from 'react';

export default function Page() {
  return createElement('form', { method: 'post' }, [
    createElement('input', { type: 'hidden', name: '$action', value: 'save', key: 'a' }),
    createElement('input', { name: 'title', key: 'b' }),
    createElement('button', { type: 'submit', key: 'c' }, 'Save'),
  ]);
}

export const actions = {
  save(context) {
    const title = context.formData.get('title');
    return new Response('saved:' + String(title), {
      status: 200,
      headers: { 'content-type': 'text/plain' },
    });
  },
  noop() {},
};
`;

const PLAIN_PAGE = `
import { createElement } from 'react';
export default function Page() {
  return createElement('p', null, 'plain');
}
`;

const PAGES: readonly PageRoute[] = [
  { route: '/action', file: 'app/action/page.tsx' },
  { route: '/plain', file: 'app/plain/page.tsx' },
];

describe('server actions', () => {
  let tempRoot: string;
  let handler: ReturnType<typeof createPageHandler>;

  beforeAll(async () => {
    tempRoot = await createTempProject();
    const buildDir = join(tempRoot, 'pages');
    await writeFileTree(buildDir, {
      'action/page.js': ACTION_PAGE,
      'plain/page.js': PLAIN_PAGE,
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

  it('вызывает action и возвращает её Response', async () => {
    const response = await handler(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ $action: 'save', title: 'Hello' }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('saved:Hello');
  });

  it('делает 303 на тот же путь, если action ничего не вернула', async () => {
    const response = await handler(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ $action: 'noop' }),
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/action');
  });

  it('отклоняет POST без $action', async () => {
    const response = await handler(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ title: 'x' }),
      }),
    );
    expect(response.status).toBe(400);
  });

  it('отклоняет чужой origin', async () => {
    const response = await handler(
      new Request('http://localhost/action', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://evil.example',
        },
        body: new URLSearchParams({ $action: 'save' }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it('не находит action у страницы без actions', async () => {
    const response = await handler(
      new Request('http://localhost/plain', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ $action: 'save' }),
      }),
    );
    expect(response.status).toBe(404);
  });
});
