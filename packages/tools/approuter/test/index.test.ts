import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppRouterScanError, scanApp } from '../src/index.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'angarika-app-router-'));
  dirs.push(root);
  for (const [path, source] of Object.entries(files)) {
    const absolute = join(root, 'src', 'app', path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, source);
  }
  return root;
}

async function scan(files: Record<string, string>) {
  return scanApp(join(await fixture(files), 'src', 'app'));
}

async function issues(files: Record<string, string>) {
  try {
    await scan(files);
  } catch (error) {
    expect(error).toBeInstanceOf(AppRouterScanError);
    return (error as AppRouterScanError).issues;
  }
  throw new Error('ожидалась AppRouterScanError');
}

describe('scanApp', () => {
  it('строит IR page/layout/route с операцией и layout-цепочкой', async () => {
    const result = await scan({
      'page.tsx': 'export default function Page() {}',
      'layout.tsx': 'export default function Root({ children }: any) { return children; }',
      'users/layout.tsx': 'export default function Users({ children }: any) { return children; }',
      'users/[id]/page.tsx': 'export default function User() {}',
      'api/route.ts':
        'export async function GET() { return Response.json({ ok: true }); }\n' +
        'export async function POST() { return new Response(null, { status: 201 }); }',
    });

    expect(result.layouts).toEqual(['layout.tsx', 'users/layout.tsx']);
    expect(result.routes).toEqual([
      expect.objectContaining({ kind: 'page', method: 'GET', path: '/' }),
      expect.objectContaining({ kind: 'route', method: 'GET', path: '/api' }),
      expect.objectContaining({ kind: 'route', method: 'POST', path: '/api' }),
      expect.objectContaining({
        kind: 'page',
        method: 'GET',
        path: '/users/:id',
        layouts: ['layout.tsx', 'users/layout.tsx'],
      }),
    ]);
    expect(result.routes[1]?.operationId).toBe('get_api');
    expect(result.routes[3]?.operationId).toBe('get_users_id');
  });

  it('поддерживает catch-all, группы и вложенные layouts', async () => {
    const result = await scan({
      'layout.tsx': 'export default function Root() { return null; }',
      'blog/(marketing)/page.tsx': 'export default function Blog() {}',
      'docs/[...slug]/page.tsx': 'export default function Docs() {}',
      'shop/(group)/product/[id]/page.tsx': 'export default function Product() {}',
    });

    expect(result.routes.map((route) => route.path)).toEqual([
      '/blog',
      '/docs/*',
      '/shop/product/:id',
    ]);
    expect(result.routes.every((route) => route.layouts.includes('layout.tsx'))).toBe(true);
  });

  it('не считает default export внутри комментария или строки', async () => {
    const errors = await issues({
      'page.tsx': "// export default function Fake() {}\nconst note = 'export default';",
    });

    expect(errors).toEqual([
      expect.objectContaining({ code: 'missing_default_export', file: 'page.tsx' }),
    ]);
  });

  it('ловит page+route на одном пути', async () => {
    const errors = await issues({
      'page.tsx': 'export default function Page() {}',
      'route.ts': 'export function GET() { return new Response(); }',
    });

    expect(errors).toEqual([expect.objectContaining({ code: 'page_route_conflict' })]);
  });

  it('ловит отсутствие метода route.ts и неизвестный mode', async () => {
    const errors = await issues({
      'page.tsx': "export const mode = 'dynamic';\nexport default function Page() {}",
      'api/route.ts': 'const GET = 1;',
    });

    expect(errors.map((error) => error.code).sort()).toEqual([
      'missing_route_method',
      'unsupported_mode',
    ]);
  });

  it('ловит разные динамические имена на одном уровне', async () => {
    const errors = await issues({
      'users/[id]/page.tsx': 'export default function ById() {}',
      'users/[slug]/page.tsx': 'export default function BySlug() {}',
    });

    expect(errors).toEqual([expect.objectContaining({ code: 'dynamic_segment_conflict' })]);
  });

  it('ловит catch-all не последним сегментом', async () => {
    const errors = await issues({
      'docs/[...slug]/edit/page.tsx': 'export default function Edit() {}',
    });

    expect(errors).toEqual([expect.objectContaining({ code: 'catch_all_not_last' })]);
  });

  it('не ломается на апострофе в JSX до default export', async () => {
    const result = await scan({
      'page.tsx': "function Hint() { return <p>Don't</p>; }\nexport default Hint;",
    });

    expect(result.routes).toEqual([expect.objectContaining({ path: '/' })]);
  });

  it('игнорирует mode в комментарии/строке, но требует литерал static', async () => {
    const ok = await scan({
      'page.tsx':
        "// mode = 'dynamic'\nconst doc = \"mode = 'dynamic'\";\n" +
        "export const mode = 'static';\nexport default function Page() {}",
    });
    expect(ok.routes).toHaveLength(1);

    const bad = await issues({
      'page.tsx': "export const mode: string = 'dynamic';\nexport default function Page() {}",
    });
    expect(bad).toEqual([expect.objectContaining({ code: 'unsupported_mode' })]);
  });

  it('catch-all внутри route-группы остаётся последним и без operationId', async () => {
    const grouped = await scan({
      'docs/[...slug]/(g)/page.tsx': 'export default function Docs() {}',
    });
    expect(grouped.routes[0]?.path).toBe('/docs/*');
    expect(grouped.routes[0]?.operationId).toBeUndefined();

    const optional = await scan({
      'docs/[[...slug]]/page.ts': 'export default function Optional() {}',
    });
    expect(optional.routes[0]?.path).toBe('/docs/*');
    expect(optional.routes[0]?.catchAll).toBe('optional');
    expect(optional.routes[0]?.operationId).toBeUndefined();

    const required = await scan({
      'docs/[...slug]/page.ts': 'export default function Required() {}',
    });
    expect(required.routes[0]?.catchAll).toBe('required');
  });

  it.skipIf(process.platform === 'win32')('отвергает : и * в статическом сегменте', async () => {
    const errors = await issues({
      'docs/a:b/page.tsx': 'export default function Page() {}',
      'docs/c*d/page.tsx': 'export default function Page() {}',
    });
    expect(errors.filter((error) => error.code === 'unsupported_segment')).toHaveLength(2);
  });

  it('ловит duplicate layout и отсутствующий root', async () => {
    const layoutErrors = await issues({
      'layout.tsx': 'export default function Root() {}',
      'layout.ts': 'export default function Root2() {}',
      'page.tsx': 'export default function Page() {}',
    });
    expect(layoutErrors).toEqual([expect.objectContaining({ code: 'duplicate_layout' })]);

    try {
      await scanApp(join(await fixture({}), 'src', 'missing'));
    } catch (error) {
      expect(error).toBeInstanceOf(AppRouterScanError);
      expect((error as AppRouterScanError).issues[0]).toMatchObject({
        code: 'app_root_not_found',
      });
      return;
    }
    throw new Error('ожидалась AppRouterScanError');
  });

  it('ловит page+route с разными методами в одном каталоге', async () => {
    const errors = await issues({
      'page.tsx': 'export default function Page() {}',
      'route.ts': 'export function POST() { return new Response(); }',
    });

    expect(errors).toEqual([expect.objectContaining({ code: 'page_route_conflict' })]);
  });

  it('ловит page/route из разных каталогов, если путь совпал через группу', async () => {
    const errors = await issues({
      '(a)/page.tsx': 'export default function Page() {}',
      'route.ts': 'export function GET() { return new Response(); }',
    });

    expect(errors).toEqual([expect.objectContaining({ code: 'page_route_conflict' })]);
  });

  it('принимает mode с переносом строки', async () => {
    const result = await scan({
      'page.tsx':
        "export const mode: 'static' | 'dynamic' =\n  'static';\n" +
        'export default function Page() {}',
    });
    expect(result.routes).toHaveLength(1);
  });
});
