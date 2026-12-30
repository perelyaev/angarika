import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@angarika/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPageHandler,
  isRedirectError,
  redirect,
  RedirectError,
  revalidatePath,
  revalidateTag,
} from './index.js';
import type { PageRoute } from './types.js';
import { cleanupTempProject, createTempProject, writeFileTree } from './test-support.fixture.js';

const PAGES: readonly PageRoute[] = [
  { route: '/products/:id', file: 'app/products/[id]/page.tsx' },
  { route: '/validated/:id', file: 'app/validated/[id]/page.tsx' },
  { route: '/query', file: 'app/query/page.tsx' },
  { route: '/cached', file: 'app/cached/page.tsx' },
  { route: '/xss', file: 'app/xss/page.tsx' },
  { route: '/error', file: 'app/error/page.tsx' },
  { route: '/error-500', file: 'app/error-500/page.tsx' },
  { route: '/timeout', file: 'app/timeout/page.tsx' },
  { route: '/plain', file: 'app/plain/page.tsx' },
  { route: '/isr', file: 'app/isr/page.tsx' },
  { route: '/boom', file: 'app/boom/page.tsx' },
  { route: '/meta', file: 'app/meta/page.tsx' },
  { route: '/meta/:id', file: 'app/meta/[id]/page.tsx' },
  { route: '/nf', file: 'app/nf/page.tsx' },
  { route: '/redir', file: 'app/redir/page.tsx' },
  { route: '/isr-tag', file: 'app/isr-tag/page.tsx' },
  { route: '/stream', file: 'app/stream/page.tsx' },
  { route: '/stream-redir', file: 'app/stream-redir/page.tsx' },
  { route: '/stream-fail', file: 'app/stream-fail/page.tsx' },
  { route: '/missing', file: 'app/missing/page.tsx' },
  { route: '/bad-props', file: 'app/bad-props/page.tsx' },
];

const PRODUCT_PAGE = `
import { createElement } from 'react';

export default function Page(props) {
  return createElement('div', null, [props.id, props.tag, props.q, props.header].join('|'));
}

export async function data(ctx) {
  return {
    id: ctx.params.id,
    tag: Array.isArray(ctx.query.tag) ? ctx.query.tag.join(',') : String(ctx.query.tag ?? ''),
    q: String(ctx.query.q ?? ''),
    header: ctx.headers.get('x-test') ?? '',
  };
}
`;

const VALIDATED_PAGE = `
const params = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (typeof value === 'object' && value !== null && /^[0-9]+$/.test(String(value.id))) {
        return { value };
      }
      return { issues: [{ message: 'id должен быть числом', path: ['id'] }] };
    },
  },
};

export const validate = { params };

export async function data() {
  globalThis.__renderReactValidatedDataCalled = true;
  return {};
}

export default function Page() {
  return null;
}
`;

const QUERY_PAGE = `
const query = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (typeof value === 'object' && value !== null && Array.isArray(value.tag) && value.tag.length > 0) {
        return { value };
      }
      return { issues: [{ message: 'tag обязателен', path: ['tag'] }] };
    },
  },
};

export const validate = { query };

export default function Page() {
  return null;
}
`;

const CACHED_PAGE = `
export default function Page() {
  return null;
}

export const cache = 'force-cache';
`;

const ISR_PAGE = `
import { createElement } from 'react';

let calls = 0;

export const revalidate = 1;

export async function data() {
  calls += 1;
  return { calls };
}

export default function Page(props) {
  return createElement('p', null, 'calls=' + props.calls);
}
`;

const BOOM_PAGE = `
export default function Page() {
  return null;
}

export async function data() {
  throw new Error('boom');
}
`;

const BOOM_ERROR = `
import { createElement } from 'react';

export default function ErrorPage(props) {
  return createElement('p', null, 'Ошибка: ' + props.error.message);
}
`;

const NOT_FOUND_PAGE = `
import { createElement } from 'react';

export default function NotFound(props) {
  return createElement('p', null, 'NF:' + props.pathname);
}
`;

const META_PAGE = `
export const metadata = { title: 'Meta title', description: 'Meta desc' };
export default function Page() { return null; }
`;

const GEN_META_PAGE = `
export async function generateMetadata({ params }) {
  return { title: 'M ' + params.id };
}
export default function Page() { return null; }
`;

const NF_PAGE = `
import { notFound } from '@angarika/render';
export async function data() { notFound(); }
export default function Page() { return null; }
`;

const REDIR_PAGE = `
import { redirect } from '@angarika/render';
export async function data() { redirect('/target', 308); }
export default function Page() { return null; }
`;

const ISR_TAG_PAGE = `
import { createElement } from 'react';
let calls = 0;
export const revalidate = 60;
export const tags = ['docs'];
export async function data() { calls += 1; return { calls }; }
export default function Page(props) { return createElement('p', null, 'TAG ' + props.calls); }
`;

const STREAM_PAGE = `
import { createElement } from 'react';
export async function data() {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { value: 'STREAM DATA' };
}
export default function Page({ value }) { return createElement('p', null, value); }
`;

const STREAM_LOADING = `
import { createElement } from 'react';
export default function Loading() { return createElement('p', null, 'LOADING'); }
`;

const STREAM_REDIRECT_PAGE = `
import { redirect } from '@angarika/render';
export async function data() { redirect('/target'); }
export default function Page() { return null; }
`;

const STREAM_FAIL_PAGE = `
export async function data() { throw new Error('SECRET-BOOM'); }
export default function Page() { return null; }
`;

const XSS_PAGE = `
import { createElement } from 'react';

export default function Page(props) {
  return createElement('p', null, props.name);
}

export async function data(ctx) {
  return { name: String(ctx.query.name ?? '') };
}
`;

const ERROR_PAGE = `
import { HttpError } from '@angarika/core';

export default function Page() {
  return null;
}

export async function data() {
  throw new HttpError(403, 'Нет доступа');
}
`;

const ERROR_500_PAGE = `
import { HttpError } from '@angarika/core';

export default function Page() {
  return null;
}

export async function data() {
  throw new HttpError(503, 'search_unavailable', { code: 'search_unavailable' });
}
`;

const TIMEOUT_PAGE = `
export default function Page() {
  return null;
}

export async function data(ctx) {
  globalThis.__renderReactTimeoutAborted = false;

  await new Promise((resolve) => {
    if (ctx.signal.aborted) {
      globalThis.__renderReactTimeoutAborted = true;
      resolve();
      return;
    }

    ctx.signal.addEventListener(
      'abort',
      () => {
        globalThis.__renderReactTimeoutAborted = true;
        resolve();
      },
      { once: true },
    );
  });

  return {};
}
`;

const PLAIN_PAGE = `
import { createElement } from 'react';

export default function Page() {
  return createElement('h1', null, 'ok');
}
`;

const globals = globalThis as unknown as Record<string, unknown>;

describe('createPageHandler', () => {
  it('render и renderer взаимоисключающие', () => {
    expect(() =>
      createPageHandler({
        root: 'app',
        buildDir: '.angarika/pages',
        pages: [],
        render: () => '',
        renderer: { render: () => '' },
      }),
    ).toThrow(TypeError);
  });

  let tempRoot = '';
  let buildDir = '';
  let handler: ReturnType<typeof createPageHandler>;

  beforeAll(async () => {
    tempRoot = await createTempProject();
    buildDir = join(tempRoot, 'pages');

    await writeFileTree(buildDir, {
      'products/[id]/page.js': PRODUCT_PAGE,
      'validated/[id]/page.js': VALIDATED_PAGE,
      'query/page.js': QUERY_PAGE,
      'cached/page.js': CACHED_PAGE,
      'isr/page.js': ISR_PAGE,
      'boom/page.js': BOOM_PAGE,
      'boom/error.js': BOOM_ERROR,
      'not-found.js': NOT_FOUND_PAGE,
      'meta/page.js': META_PAGE,
      'meta/[id]/page.js': GEN_META_PAGE,
      'nf/page.js': NF_PAGE,
      'redir/page.js': REDIR_PAGE,
      'isr-tag/page.js': ISR_TAG_PAGE,
      'stream/page.js': STREAM_PAGE,
      'stream/loading.js': STREAM_LOADING,
      'stream-redir/page.js': STREAM_REDIRECT_PAGE,
      'stream-fail/page.js': STREAM_FAIL_PAGE,
      'stream-fail/loading.js': STREAM_LOADING,
      'xss/page.js': XSS_PAGE,
      'error/page.js': ERROR_PAGE,
      'error-500/page.js': ERROR_500_PAGE,
      'timeout/page.js': TIMEOUT_PAGE,
      'plain/page.js': PLAIN_PAGE,
      'bad-props/page.js': BAD_PROPS_PAGE,
    });

    handler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      cacheMaxAge: 120,
    });
  });

  afterAll(async () => {
    await cleanupTempProject(tempRoot);
  });

  it('вызывает data с params/query/headers и рендерит props', async () => {
    const response = await handler(
      new Request('http://localhost/products/42?tag=a&tag=b&q=x', {
        headers: { 'x-test': 'yes' },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('42|a,b|x|yes');
  });

  it('не смешивает параллельные персонализированные рендеры', async () => {
    const [first, second] = await Promise.all([
      handler(
        new Request('http://localhost/products/1', {
          headers: { cookie: 'user=A', 'x-test': 'A' },
        }),
      ),
      handler(
        new Request('http://localhost/products/1', {
          headers: { cookie: 'user=B', 'x-test': 'B' },
        }),
      ),
    ]);

    await expect(first.text()).resolves.toContain('|A');
    await expect(second.text()).resolves.toContain('|B');
  });

  it('не смешивает анонимные рендеры с разными заголовками', async () => {
    const [first, second] = await Promise.all([
      handler(new Request('http://localhost/products/2', { headers: { 'x-test': 'A' } })),
      handler(new Request('http://localhost/products/2', { headers: { 'x-test': 'B' } })),
    ]);

    await expect(first.text()).resolves.toContain('|A');
    await expect(second.text()).resolves.toContain('|B');
  });

  it('принимает ctx-подобный объект с request', async () => {
    const response = await handler({
      request: new Request('http://localhost/products/7?q=y'),
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('7||y|');
  });

  it('отдаёт 404, если страницы нет в IR', async () => {
    const response = await handler(new Request('http://localhost/unknown'));

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('NF:/unknown');
  });

  it('notFound() из data отдаёт 404-страницу', async () => {
    const response = await handler(new Request('http://localhost/nf'));
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('NF:/nf');
  });

  it('redirect() из data отдаёт 3xx с Location', async () => {
    const response = await handler(new Request('http://localhost/redir'));

    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('/target');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('redirect кодирует не-ASCII Location и требует валидный status', () => {
    try {
      redirect('/привет?q=мир');
      throw new Error('redirect не бросил');
    } catch (error) {
      expect(error).toBeInstanceOf(RedirectError);
      expect((error as RedirectError).location).toContain('%D0');
    }
    expect(isRedirectError({ name: 'RedirectError', location: '/x' })).toBe(false);
  });

  it('отдаёт 400 без внутренностей при ошибке validate', async () => {
    const response = await handler(new Request('http://localhost/validated/abc'));

    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      readonly code: string;
      readonly issues: readonly { readonly message: string }[];
    };

    expect(body.code).toBe('validation_error');
    expect(body.issues[0]?.message).toContain('id');
    expect(JSON.stringify(body)).not.toContain('at ');
    expect(globals.__renderReactValidatedDataCalled).toBeUndefined();
  });

  it('пропускает валидные params дальше в data', async () => {
    const response = await handler(new Request('http://localhost/validated/42'));

    expect(response.status).toBe(200);
    expect(globals.__renderReactValidatedDataCalled).toBe(true);
  });

  it('валидирует query с повторяющимися параметрами как массив', async () => {
    const valid = await handler(new Request('http://localhost/query?tag=a&tag=b'));
    const invalid = await handler(new Request('http://localhost/query?tag=a'));

    expect(valid.status).toBe(200);
    expect(invalid.status).toBe(400);
  });

  it('отдаёт 500 с подсказкой о сборке, если файла сборки нет', async () => {
    const response = await handler(new Request('http://localhost/missing'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain('запустите сборку страниц');
    expect(body).not.toContain('ENOENT');
  });

  it('пробрасывает статус HttpError из data без стека в теле', async () => {
    const response = await handler(new Request('http://localhost/error'));
    const body = await response.text();

    expect(response.status).toBe(403);
    expect(body).toContain('Нет доступа');
    expect(body).not.toContain('ERROR_PAGE');
    expect(body).not.toContain('at ');
  });

  it('HttpError 5xx попадает в onError один раз, details не утекают в тело', async () => {
    const errors: unknown[] = [];
    const errorHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      onError: (error) => errors.push(error),
    });

    const response = await errorHandler(new Request('http://localhost/error-500'));
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(body).toContain('search_unavailable');
    expect(body).not.toContain('at ');
    expect(errors).toHaveLength(1);
  });

  it('рендерит ближайший error.tsx при падении data', async () => {
    const response = await handler(new Request('http://localhost/boom'));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(body).toContain('Ошибка: Внутренняя ошибка сервера');
    expect(body).not.toContain('boom');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('экранирует XSS-текст из data', async () => {
    const name = encodeURIComponent('<script>alert(1)</script>');
    const response = await handler(new Request(`http://localhost/xss?name=${name}`));
    const body = await response.text();

    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(body).not.toContain('<script>');
  });

  it('отдаёт metadata и generateMetadata в default shell', async () => {
    const staticBody = await (await handler(new Request('http://localhost/meta'))).text();
    expect(staticBody).toContain('<title>Meta title</title>');
    expect(staticBody).toContain('<meta name="description" content="Meta desc">');

    const dynamicBody = await (await handler(new Request('http://localhost/meta/42'))).text();
    expect(dynamicBody).toContain('<title>M 42</title>');
  });

  it('layout metadata задаёт defaults, page metadata перекрывает', async () => {
    const dir = await mkdtemp(join(tempRoot, 'layout-meta-'));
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

    const layoutHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir: dir,
      pages: [{ route: '/layout-meta', file: 'layout-meta/page.js' }],
    });
    const body = await (await layoutHandler(new Request('http://localhost/layout-meta'))).text();

    expect(body).toContain('<title>Page T</title>');
    expect(body).toContain('<meta name="description" content="Layout D">');
  });

  it('ставит no-store по умолчанию и public для force-cache', async () => {
    const plain = await handler(new Request('http://localhost/plain'));
    const cached = await handler(new Request('http://localhost/cached'));

    expect(plain.headers.get('cache-control')).toBe('no-store');
    expect(cached.headers.get('cache-control')).toBe('public, max-age=120');
    expect(cached.headers.get('vary')).toBe('Cookie, Authorization');
  });

  it('ISR: свежий кэш и stale-while-revalidate', async () => {
    const first = await handler(new Request('http://localhost/isr'));
    expect(await first.text()).toContain('calls=1');
    expect(first.headers.get('cache-control')).toBe('public, s-maxage=1, stale-while-revalidate=1');
    expect(first.headers.get('vary')).toBe('Cookie, Authorization');

    const second = await handler(new Request('http://localhost/isr'));
    expect(await second.text()).toContain('calls=1');

    await new Promise((resolve) => setTimeout(resolve, 1100));
    const stale = await handler(new Request('http://localhost/isr'));
    expect(await stale.text()).toContain('calls=1');

    let refreshed = '';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      refreshed = await (await handler(new Request('http://localhost/isr'))).text();
      if (refreshed.includes('calls=2')) break;
    }
    expect(refreshed).toContain('calls=2');

    const personalized = await handler(
      new Request('http://localhost/isr', { headers: { cookie: 'sid=1' } }),
    );
    expect(await personalized.text()).toContain('calls=3');
    expect(personalized.headers.get('cache-control')).toBe('no-store');
  }, 20_000);

  it('revalidatePath и revalidateTag сбрасывают ISR', async () => {
    const first = await (await handler(new Request('http://localhost/isr-tag?q=1'))).text();
    const cached = await (await handler(new Request('http://localhost/isr-tag?q=1'))).text();
    expect(cached).toBe(first);

    revalidatePath('/isr-tag');
    const byPath = await (await handler(new Request('http://localhost/isr-tag?q=1'))).text();
    expect(byPath).not.toBe(first);

    revalidateTag('docs');
    const byTag = await (await handler(new Request('http://localhost/isr-tag?q=1'))).text();
    expect(byTag).not.toBe(byPath);
  });

  it('streaming отдаёт loading и затем данные', async () => {
    const streamHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      streaming: true,
    });

    const response = await streamHandler(new Request('http://localhost/stream'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const body = await response.text();
    expect(body).toContain('LOADING');
    expect(body).toContain('STREAM DATA');
  });

  it('streaming переживает redirect() из data без unhandled rejection', async () => {
    const streamHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      streaming: true,
      onError: () => undefined,
    });

    const response = await streamHandler(new Request('http://localhost/stream-redir'));
    expect(response.status).toBe(200);
    await response.text();
  });

  it('streaming показывает error fallback при падении data', async () => {
    const streamHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      streaming: true,
      onError: () => undefined,
    });

    const response = await streamHandler(new Request('http://localhost/stream-fail'));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('stream-error');
  });

  it('дисковый ISR переживает новый handler', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'angarika-isr-'));
    try {
      const firstHandler = createPageHandler({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: PAGES,
        revalidateDir: cacheDir,
      });
      const first = await firstHandler(new Request('http://localhost/isr?disk=1'));
      const firstBody = await first.text();

      let files: string[] = [];
      for (let attempt = 0; attempt < 20; attempt += 1) {
        files = await readdir(cacheDir);
        if (files.some((file) => file.endsWith('.json'))) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const cacheFile = files.find((file) => file.endsWith('.json'));
      if (cacheFile === undefined) throw new Error('дисковый ISR не записал файл');
      const persisted = JSON.parse(await readFile(join(cacheDir, cacheFile), 'utf8')) as {
        html: string;
      };
      expect(persisted.html).toContain('calls=');

      const secondHandler = createPageHandler({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: PAGES,
        revalidateDir: cacheDir,
      });
      const second = await secondHandler(new Request('http://localhost/isr?disk=1'));
      expect(await second.text()).toBe(firstBody);
    } finally {
      await rm(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }, 20_000);

  it('дисковый ISR игнорирует файл с чужим именем', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'angarika-isr-evil-'));
    try {
      await writeFile(
        join(cacheDir, 'evil.json'),
        JSON.stringify({
          key: 'http://localhost/isr?poison=1',
          html: '<p>POISONED</p>',
          revalidate: 600,
          storedAt: Date.now(),
        }),
        'utf8',
      );
      const isolated = createPageHandler({
        root: join(tempRoot, 'app'),
        buildDir,
        pages: PAGES,
        revalidateDir: cacheDir,
      });

      const body = await (await isolated(new Request('http://localhost/isr?poison=1'))).text();
      expect(body).not.toContain('POISONED');
      expect(body).toContain('calls=');
    } finally {
      await rm(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('не отдаёт public при Cookie/Authorization', async () => {
    const cookie = await handler(
      new Request('http://localhost/cached', { headers: { cookie: 'sid=1' } }),
    );
    const authorization = await handler(
      new Request('http://localhost/cached', {
        headers: { authorization: 'Bearer token' },
      }),
    );

    for (const response of [cookie, authorization]) {
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(response.headers.get('cache-control')).not.toContain('public');
    }
  });

  it('прерывает data по таймауту и отдаёт 500', async () => {
    const errors: unknown[] = [];
    const timeoutHandler = createPageHandler({
      root: join(tempRoot, 'app'),
      buildDir,
      pages: PAGES,
      dataTimeoutMs: 30,
      onError: (error) => errors.push(error),
    });

    const response = await timeoutHandler(new Request('http://localhost/timeout'));

    expect(response.status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(globals.__renderReactTimeoutAborted).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('не перехватывает API-роут при подключении страниц через /*', async () => {
    const app = createApp();
    app.get('/products', () => ({ api: true }));
    app.get('/*', handler);

    const apiResponse = await app.fetch(new Request('http://localhost/products'));
    const pageResponse = await app.fetch(new Request('http://localhost/products/9'));

    expect(await apiResponse.json()).toEqual({ api: true });
    expect(pageResponse.headers.get('content-type')).toContain('text/html');
    expect(await pageResponse.text()).toContain('9|||');
  });
});

const BAD_PROPS_PAGE = `
export default function Page() {
  return null;
}

export function data() {
  return ['not', 'props'];
}
`;
it('data вернула не объект — 500 без пустой страницы', async () => {
  const temp = await createTempProject('render-bad-props-');
  try {
    const buildDir = join(temp, 'pages');
    await writeFileTree(buildDir, { 'bad-props/page.js': BAD_PROPS_PAGE });
    const badHandler = createPageHandler({
      root: join(temp, 'app'),
      buildDir,
      pages: [{ route: '/bad-props', file: 'app/bad-props/page.tsx' }],
    });

    const response = await badHandler(new Request('http://localhost/bad-props'));
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.not.toContain('notprops');
  } finally {
    await cleanupTempProject(temp);
  }
});

it('html-фенс с <html> в markdown не даёт 500 на шве markdown→handler', async () => {
  const temp = await createTempProject('render-handler-html-');
  try {
    const buildDir = join(temp, 'pages');
    await writeFileTree(buildDir, {
      'html-fence/page.js':
        'const html = \'<pre><code class="hljs language-html">' +
        "&lt;html&gt;&lt;body&gt;x&lt;/body&gt;&lt;/html&gt;</code></pre>';\n" +
        'export { html };\n',
    });
    const htmlHandler = createPageHandler({
      root: join(temp, 'app'),
      buildDir,
      pages: [{ route: '/html-fence', file: 'app/html-fence/page.md' }],
    });

    const response = await htmlHandler(new Request('http://localhost/html-fence'));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('&lt;html&gt;');
  } finally {
    await cleanupTempProject(temp);
  }
});
