import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  createTempDir,
  removeTempDirs,
  runIn,
  writeFakeApp,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

async function fakeProject(): Promise<string> {
  const directory = await createTempDir();
  await writeFakeApp(directory);
  await writeMjsConfig(directory);
  return directory;
}

describe('route:list', () => {
  it('печатает таблицу IR без запуска сервера', async () => {
    const directory = await fakeProject();

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('METHOD');
    expect(result.stdout).toContain('GET');
    expect(result.stdout).toContain('/health');
    expect(result.stdout).toContain('POST');
    expect(result.stdout).toContain('/users');
    expect(result.stdout).toContain('auth');
    expect(result.stdout).toContain('create user');
    expect(result.stderr).toBe('');
  });

  it('--json отдаёт стабильную структуру', async () => {
    const directory = await fakeProject();

    const result = await runIn(directory, ['route:list', '--json']);
    const payload = JSON.parse(result.stdout) as {
      contractVersion: number;
      count: number;
      routes: { method: string; path: string; guards?: string[]; description?: string }[];
    };

    expect(result.code).toBe(0);
    expect(payload.contractVersion).toBe(1);
    expect(payload.count).toBe(2);
    expect(payload.routes[0]).toEqual({ method: 'GET', path: '/health', route: '/health' });
    expect(payload.routes[1]).toEqual({
      method: 'POST',
      path: '/users',
      route: '/users',
      guards: ['auth'],
      description: 'create user',
    });
  });

  it('пустой IR — явное сообщение, а не пустая таблица', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(
      directory,
      'export function createApp() {\n  return { routes() { return []; } };\n}\n',
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('маршруты не найдены');
  });

  it('поддерживает app-объект и default-функцию', async () => {
    const asObject = await createTempDir();
    await writeMjsConfig(asObject);
    await writeFakeApp(
      asObject,
      "export const app = { routes() { return [{ method: 'GET', path: '/obj' }]; } };\n",
    );
    expect((await runIn(asObject, ['route:list'])).stdout).toContain('/obj');

    const asDefault = await createTempDir();
    await writeMjsConfig(asDefault);
    await writeFakeApp(
      asDefault,
      'export default function () {\n' +
        "  return { routes() { return [{ method: 'GET', path: '/default' }]; } };\n" +
        '}\n',
    );
    expect((await runIn(asDefault, ['route:list'])).stdout).toContain('/default');
  });

  it('работает с angarika.config.ts', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeFileIn(
      directory,
      'angarika.config.ts',
      "export default { app: './src/app.mjs' };\n",
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });

  it('отказывается импортировать app с top-level listen', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(
      directory,
      'const app = { routes() { return []; } };\napp.listen(3000);\nexport { app };\n',
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('верхнем уровне');
    expect(result.stderr).toContain('listen');
    expect(result.stdout).toBe('');
  });

  it('находит конфиг выше cwd', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeMjsConfig(directory);
    const nested = join(directory, 'src', 'nested');
    await writeFileIn(directory, join('src', 'nested', '.keep'), '');

    const result = await runIn(nested, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });
});

describe('route:list — сканер app/', () => {
  async function pageProject(): Promise<string> {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory);
    await writeFileIn(directory, 'app/page.tsx', 'export const data = 1;');
    await writeFileIn(directory, 'app/products/page.tsx', 'export default function Page() {}');
    await writeFileIn(directory, 'app/products/[id]/page.tsx', 'export const cache = "no-store";');
    await writeFileIn(directory, 'app/products/[id]/update.ts', 'export const update = true;');
    return directory;
  }

  it('печатает FILE/METHOD/ROUTE/SOURCE', async () => {
    const directory = await pageProject();
    const result = await runIn(directory, ['route:list']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('FILE');
    expect(result.stdout).toContain('SOURCE');
    expect(result.stdout).toContain('app/products/[id]/page.tsx');
    expect(result.stdout).toContain('/products/:id');
    expect(result.stdout).toContain('PATCH');
  });

  it('--json и --filter', async () => {
    const directory = await pageProject();
    const result = await runIn(directory, ['route:list', '--json', '--filter', 'products']);
    const payload = JSON.parse(result.stdout) as {
      count: number;
      routes: { file: string; method: string; path: string; route: string; source: string }[];
    };
    expect(result.code).toBe(0);
    expect(payload.count).toBe(3);
    expect(payload.routes.every((row) => row.route.startsWith('/products'))).toBe(true);
    expect(payload.routes.every((row) => row.path === row.route)).toBe(true);
    expect(payload.routes.find((row) => row.file.endsWith('update.ts'))).toMatchObject({
      method: 'PATCH',
      path: '/products/:id',
      route: '/products/:id',
      source: 'convention',
      exports: ['update'],
      operationId: 'patch_products_id',
    });
  });

  it('--json сохраняет override и IR-поля WS/guards', async () => {
    const appDir = await pageProject();
    await writeFileIn(appDir, 'app/custom/page.tsx', "export const route = 'PUT /custom/:id';");
    const scanned = JSON.parse((await runIn(appDir, ['route:list', '--json'])).stdout) as {
      routes: { file: string; method: string; path: string; route: string; source: string }[];
    };
    expect(scanned.routes.find((row) => row.file.endsWith('custom/page.tsx'))).toMatchObject({
      method: 'PUT',
      path: '/custom/:id',
      route: '/custom/:id',
      source: 'override',
    });

    const irDir = await createTempDir();
    await writeMjsConfig(irDir);
    await writeFakeApp(
      irDir,
      'export const app = { routes() { return [' +
        "{ method: 'GET', path: '/health' }, " +
        "{ method: 'WS', path: '/socket' }, " +
        "{ method: 'POST', path: '/users', guards: [{ name: 'auth' }], description: 'create' }" +
        ']; } };\n',
    );
    const ir = JSON.parse((await runIn(irDir, ['route:list', '--json'])).stdout) as {
      routes: { method: string; path: string; route: string; guards?: string[] }[];
    };
    expect(ir.routes).toEqual([
      { method: 'GET', path: '/health', route: '/health' },
      { method: 'WS', path: '/socket', route: '/socket' },
      {
        method: 'POST',
        path: '/users',
        route: '/users',
        guards: ['auth'],
        description: 'create',
      },
    ]);
  });

  it('конфликт валит build', async () => {
    const directory = await pageProject();
    await writeFileIn(directory, 'package.json', JSON.stringify({ name: 'x', private: true }));
    await writeFileIn(directory, 'app/a/page.tsx', 'export const route = "GET /products";');
    const result = await runIn(directory, ['build', '--dry-run']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('конфликт маршрутов');
    expect(result.stderr).toContain('app/a/page.tsx');
  });
});

describe('route:list — src/app', () => {
  it('читает src/app через approuter и отдаёт канонический JSON', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory);
    await writeFileIn(directory, 'src/app/page.tsx', 'export default function Home() {}');
    await writeFileIn(directory, 'src/app/docs/page.tsx', 'export default function Docs() {}');
    await writeFileIn(
      directory,
      'src/app/api/route.ts',
      'export function GET() { return new Response(); }',
    );

    const result = await runIn(directory, ['route:list', '--json']);
    const payload = JSON.parse(result.stdout) as {
      count: number;
      routes: {
        kind: string;
        method: string;
        path: string;
        route: string;
        file: string;
        layouts: string[];
        operationId?: string;
      }[];
    };

    expect(result.code).toBe(0);
    expect(payload.count).toBe(3);
    expect(payload.routes).toEqual([
      expect.objectContaining({ kind: 'page', method: 'GET', path: '/', route: '/' }),
      expect.objectContaining({
        kind: 'route',
        method: 'GET',
        path: '/api',
        file: 'api/route.ts',
      }),
      expect.objectContaining({
        kind: 'page',
        method: 'GET',
        path: '/docs',
        file: 'docs/page.tsx',
      }),
    ]);
    expect(payload.routes.every((row) => row.path === row.route)).toBe(true);
  });

  it('печатает таблицу src/app', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(directory);
    await writeFileIn(directory, 'src/app/page.tsx', 'export default function Home() {}');

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('KIND');
    expect(result.stdout).toContain('page');
    expect(result.stdout).toContain('page.tsx');
  });
});
it('--filter работает в IR-fallback без app/', async () => {
  const directory = await fakeProject();
  const result = await runIn(directory, ['route:list', '--filter', 'health']);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('/health');
  expect(result.stdout).not.toContain('/users');
});
