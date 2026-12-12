import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { operationIdOf } from '@angarika/core';
import { operationIdFor, RouteConflictError, scanRoutes } from '../src/route-scan.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'angarika-routes-'));
  dirs.push(root);
  for (const [path, contents] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, contents);
  }
  return root;
}

describe('сканер app/**/page.tsx', () => {
  it('деривирует вложенность, [id] и мутации', async () => {
    const root = await project({
      'app/page.tsx': 'export const data = 1;',
      'app/products/page.tsx': 'export default function Page() {}',
      'app/products/[id]/page.tsx': 'export const cache = "no-store";',
      'app/products/[id]/update.ts': 'export const update = true;',
      'app/products/[id]/remove.ts': 'export const remove = true;',
    });

    const result = await scanRoutes(root);
    expect(result.routes.map((r) => `${r.method} ${r.route} ${r.source}`)).toEqual([
      'GET / convention',
      'GET /products convention',
      'DELETE /products/:id convention',
      'GET /products/:id convention',
      'PATCH /products/:id convention',
    ]);
    expect(
      result.routes.find((r) => r.method === 'GET' && r.route === '/products/:id')?.operationId,
    ).toBe(operationIdFor('GET', '/products/:id'));
  });

  it('route-экспорт перебивает конвенцию', async () => {
    const root = await project({
      'app/old/page.tsx': "export const route = 'PATCH /new/:id';",
    });

    const [route] = (await scanRoutes(root)).routes;
    expect(route).toMatchObject({ method: 'PATCH', route: '/new/:id', source: 'override' });
  });

  it('плоский legacy-файл с [id] разбирается', async () => {
    const root = await project({ 'app/products/[id].page.tsx': 'export const data = 1;' });
    const [route] = (await scanRoutes(root)).routes;
    expect(route).toMatchObject({ route: '/products/:id', source: 'legacy' });
  });

  it('operationId не зависит от файла: nested и flat дают одно значение', async () => {
    const nested = await project({ 'app/products/[id]/page.tsx': 'export const data = 1;' });
    const flat = await project({ 'app/products/[id].page.tsx': 'export const data = 1;' });
    const a = (await scanRoutes(nested)).routes[0];
    const b = (await scanRoutes(flat)).routes[0];
    expect(a?.operationId).toBe(b?.operationId);
  });

  it('конфликт путь+метод падает с обоими файлами и SOURCE', async () => {
    const root = await project({
      'app/a/page.tsx': 'export const route = "GET /products/:id";',
      'app/b/page.tsx': 'export const route = "GET /products/:id";',
    });

    await expect(scanRoutes(root)).rejects.toThrow(RouteConflictError);
    await expect(scanRoutes(root)).rejects.toThrow(/a\/page\.tsx \(override\)/);
    await expect(scanRoutes(root)).rejects.toThrow(/b\/page\.tsx \(override\)/);
  });

  it('operationId совпадает с core и валиден для дефисов', async () => {
    const root = await project({ 'app/my-items/page.tsx': 'export const data = 1;' });
    const [route] = (await scanRoutes(root)).routes;
    expect(route?.operationId).toBe(operationIdOf('GET', '/my-items'));
    expect(route?.operationId).toBe('get_my_items');
  });

  it('комментарии и строки не активируют route/cache/tags', async () => {
    const root = await project({
      'app/x/page.tsx':
        '// export const route = "PATCH /hijacked";\n' +
        'const text = "export const route = \\"DELETE /hijacked\\"";\n' +
        '/* export const cache = "no-store"; export const tags = ["x"]; */\n' +
        'export const data = 1;',
    });

    const [route] = (await scanRoutes(root)).routes;
    expect(route).toMatchObject({ route: '/x', source: 'convention' });
    expect(route?.cache).toBeUndefined();
    expect(route?.tags).toBeUndefined();
  });

  it('не исполняет page.tsx', async () => {
    const root = await project({
      'app/evil/page.tsx': 'throw new Error("executed"); export const data = 1;',
    });
    await expect(scanRoutes(root)).resolves.toMatchObject({ routes: [{ route: '/evil' }] });
  });

  it('verbose-метаданные cache/tags читаются', async () => {
    const root = await project({
      'app/x/page.tsx': 'export const cache = "force-cache"; export const tags = ["a", "b"];',
    });
    const [route] = (await scanRoutes(root)).routes;
    expect(route).toMatchObject({ cache: 'force-cache', tags: ['a', 'b'] });
  });
});

describe('route-scan: расширенные случаи', () => {
  it('override сохраняет PUT/HEAD, не коэрцит в PATCH/GET', async () => {
    const root = await project({
      'app/put/page.tsx': 'export const route = "PUT /items/:id";',
      'app/head/page.tsx': 'export const route = "HEAD /items/:id";',
    });
    const routes = (await scanRoutes(root)).routes;
    expect(routes.map((r) => r.method)).toEqual(['HEAD', 'PUT']);
  });

  it('мутация без page.tsx создаёт API-only роут', async () => {
    const root = await project({ 'app/webhooks/create.ts': 'export const create = 1;' });
    const [route] = (await scanRoutes(root)).routes;
    expect(route).toMatchObject({ method: 'POST', route: '/webhooks' });
  });

  it('override страницы задаёт путь колоцированной мутации', async () => {
    const root = await project({
      'app/old/page.tsx': 'export const route = "GET /new/:id";',
      'app/old/update.ts': 'export const update = 1;',
    });
    const routes = (await scanRoutes(root)).routes;
    expect(routes.map((r) => `${r.method} ${r.route}`)).toEqual(['GET /new/:id', 'PATCH /new/:id']);
  });
});

describe('route-scan: конфликты 1.7.0', () => {
  it('override-мутация конфликтует с колоцированной мутацией нового пути', async () => {
    const root = await project({
      'app/old/page.tsx': 'export const route = "GET /new/:id";',
      'app/old/update.ts': 'export const update = 1;',
      'app/new/[id]/page.tsx': 'export const data = 1;',
      'app/new/[id]/update.ts': 'export const update = 1;',
    });
    await expect(scanRoutes(root)).rejects.toThrow(/PATCH \/new\/:id/);
  });

  it('API-only мутация конфликтует с существующим POST', async () => {
    const root = await project({
      'app/webhooks/create.ts': 'export const create = 1;',
      'app/other/page.tsx': 'export const route = "POST /webhooks";',
    });
    await expect(scanRoutes(root)).rejects.toThrow(/POST \/webhooks/);
  });
});

describe('markdown-страницы', () => {
  it('видит page.md как GET-страницу', async () => {
    const root = await project({ 'app/docs/page.md': '# Docs\n' });
    const [route] = (await scanRoutes(root)).routes;

    expect(route).toMatchObject({
      method: 'GET',
      route: '/docs',
      source: 'convention',
      exports: [],
    });
  });

  it('page.md + page.tsx — конфликт с обоими путями', async () => {
    const root = await project({
      'app/docs/page.md': '# Docs\n',
      'app/docs/page.tsx': 'export default function Page() {}',
    });

    await expect(scanRoutes(root)).rejects.toThrow(RouteConflictError);
    await expect(scanRoutes(root)).rejects.toThrow(/app\/docs\/page\.md/u);
    await expect(scanRoutes(root)).rejects.toThrow(/app\/docs\/page\.tsx/u);
  });

  it('markdown не читает route/cache/tags из текста', async () => {
    const root = await project({
      'app/docs/page.md':
        'export const route = "GET /evil";\nexport const cache = "force-cache";\n' +
        'export const tags = ["x"];\n',
    });
    const [route] = (await scanRoutes(root)).routes;

    expect(route).toMatchObject({ route: '/docs', source: 'convention' });
    expect(route?.cache).toBeUndefined();
    expect(route?.tags).toBeUndefined();
  });
});

it('объектная форма route сохраняет метод', async () => {
  const root = await project({
    'app/object/page.tsx': "export const route = { method: 'PUT', path: '/custom/:id' };",
  });
  const [route] = (await scanRoutes(root)).routes;
  expect(route).toMatchObject({ method: 'PUT', route: '/custom/:id' });
});

it('невалидный метод объекта падает в GET', async () => {
  const root = await project({
    'app/bad-method/page.tsx': "export const route = { method: 'TRACE', path: '/x' };",
  });
  const [route] = (await scanRoutes(root)).routes;
  expect(route).toMatchObject({ method: 'GET', route: '/x' });
});

it('index.page.tsx не добавляет сегмент index', async () => {
  const root = await project({ 'app/webhooks/index.page.tsx': 'export const data = 1;' });
  const [route] = (await scanRoutes(root)).routes;
  expect(route).toMatchObject({ route: '/webhooks', source: 'legacy' });
});

it('lowercase-метод объекта нормализуется в uppercase', async () => {
  const root = await project({
    'app/lower/page.tsx': "export const route = { method: 'put', path: '/lower' };",
  });
  const [route] = (await scanRoutes(root)).routes;
  expect(route).toMatchObject({ method: 'PUT', route: '/lower' });
});
