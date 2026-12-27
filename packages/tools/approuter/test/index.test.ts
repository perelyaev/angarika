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
});
