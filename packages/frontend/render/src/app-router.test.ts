import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { mountAppRouter } from './index.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'angarika-app-router-'));
  dirs.push(dir);
  for (const [file, content] of Object.entries(files)) {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
  }
  return dir;
}

describe('mountAppRouter', () => {
  it('регистрирует route.ts и страницы из buildDir', async () => {
    const dir = await project({
      'api/route.js':
        'export function GET(request) { return new Response("api:" + new URL(request.url).pathname); }\n',
    });
    const app = createApp();

    await mountAppRouter({
      app,
      root: dir,
      buildDir: dir,
      routes: [{ kind: 'route', method: 'GET', path: '/api', file: 'api/route.ts' }],
      loadModule: () =>
        Promise.resolve({
          GET: (request: Request) => new Response(`api:${new URL(request.url).pathname}`),
        }),
    });

    const response = await app.fetch(new Request('http://localhost/api'));
    await expect(response.text()).resolves.toBe('api:/api');
  });

  it('optional catch-all регистрирует и родительский путь', async () => {
    const dir = await project({
      'docs/[...slug]/route.js':
        'export function GET(request) { return new Response(new URL(request.url).pathname); }\n',
    });
    const app = createApp();

    await mountAppRouter({
      app,
      root: dir,
      buildDir: dir,
      routes: [
        {
          kind: 'route',
          method: 'GET',
          path: '/docs/*',
          file: 'docs/[...slug]/route.ts',
          catchAll: 'optional',
        },
      ],
      loadModule: () =>
        Promise.resolve({
          GET: (request: Request) => new Response(new URL(request.url).pathname),
        }),
    });

    await expect((await app.fetch(new Request('http://localhost/docs'))).text()).resolves.toBe(
      '/docs',
    );
    await expect((await app.fetch(new Request('http://localhost/docs/a'))).text()).resolves.toBe(
      '/docs/a',
    );
  });

  it('падает, если route.ts не экспортирует метод', async () => {
    const dir = await project({ 'api/route.js': 'export const POST = () => new Response();\n' });
    const app = createApp();

    await expect(
      mountAppRouter({
        app,
        root: dir,
        buildDir: dir,
        routes: [{ kind: 'route', method: 'GET', path: '/api', file: 'api/route.ts' }],
        loadModule: () => Promise.resolve({ POST: () => new Response() }),
      }),
    ).rejects.toThrow(/не экспортирует GET/u);
  });

  it('монтирует middleware.ts перед маршрутами', async () => {
    const dir = await project({ 'middleware.js': 'export default function () {}\n' });
    const app = createApp();

    await mountAppRouter({
      app,
      root: dir,
      buildDir: dir,
      routes: [{ kind: 'route', method: 'GET', path: '/api', file: 'api/route.ts' }],
      loadModule: (path) =>
        Promise.resolve(
          path.endsWith('middleware.js')
            ? {
                default: (
                  ctx: { setResponseHeader(name: string, value: string): void },
                  next: () => Promise<void>,
                ) => {
                  ctx.setResponseHeader('x-middleware', '1');
                  return next();
                },
              }
            : { GET: () => new Response('ok') },
        ),
    });

    const response = await app.fetch(new Request('http://localhost/api'));
    expect(response.headers.get('x-middleware')).toBe('1');
    expect(await response.text()).toBe('ok');
  });

  it('не выпускает путь за buildDir', async () => {
    const dir = await project({ 'api/route.js': 'export const GET = () => new Response();\n' });
    const app = createApp();

    await expect(
      mountAppRouter({
        app,
        root: dir,
        buildDir: dir,
        routes: [{ kind: 'route', method: 'GET', path: '/api', file: '../outside/route.ts' }],
        loadModule: () => Promise.resolve({ GET: () => new Response() }),
      }),
    ).rejects.toThrow(/пределы buildDir/u);
  });

  it('middleware:false не монтирует middleware', async () => {
    const dir = await project({ 'middleware.js': 'export default () => {};\n' });
    const app = createApp();

    await mountAppRouter({
      app,
      root: dir,
      buildDir: dir,
      middleware: false,
      routes: [{ kind: 'route', method: 'GET', path: '/api', file: 'api/route.ts' }],
      loadModule: () => Promise.resolve({ GET: () => new Response('ok') }),
    });

    const response = await app.fetch(new Request('http://localhost/api'));
    expect(response.headers.get('x-middleware')).toBeNull();
  });

  it('падает, если middleware не экспортирует default-функцию', async () => {
    const dir = await project({ 'middleware.js': 'export const value = 1;\n' });

    await expect(
      mountAppRouter({
        app: createApp(),
        root: dir,
        buildDir: dir,
        routes: [],
        loadModule: () => Promise.resolve({ value: 1 }),
      }),
    ).rejects.toThrow(/middleware\.js не экспортирует default/u);
  });

  it('монтирует sitemap.xml и robots.txt', async () => {
    const dir = await project({ 'sitemap.js': '', 'robots.js': '' });
    const app = createApp();

    await mountAppRouter({
      app,
      root: dir,
      buildDir: dir,
      routes: [],
      loadModule: (path) =>
        Promise.resolve(
          path.endsWith('sitemap.js')
            ? { default: () => [{ url: 'https://example.com/a', priority: 0.5 }] }
            : {
                default: () => ({
                  rules: { userAgent: '*', disallow: '/admin' },
                  sitemap: 'https://example.com/sitemap.xml',
                }),
              },
        ),
    });

    const sitemap = await app.fetch(new Request('http://localhost/sitemap.xml'));
    expect(sitemap.headers.get('content-type')).toContain('application/xml');
    expect(await sitemap.text()).toContain('<loc>https://example.com/a</loc>');

    const robots = await app.fetch(new Request('http://localhost/robots.txt'));
    expect(robots.headers.get('content-type')).toContain('text/plain');
    expect(await robots.text()).toContain('Disallow: /admin');
  });
});
