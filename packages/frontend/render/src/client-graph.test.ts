// @vitest-environment node
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { pathToFileURL } from 'node:url';
import {
  buildPages,
  clientModuleId,
  hasUseClientDirective,
  PAGE_MANIFEST_FILE,
} from './build-pages.js';
import { cleanupTempProject, createTempProject } from './test-support.fixture.js';

const roots: string[] = [];

async function project(files: Record<string, string>): Promise<string> {
  const root = await createTempProject();
  roots.push(root);
  const app = join(root, 'app');
  await mkdir(app, { recursive: true });

  for (const [name, source] of Object.entries(files)) {
    const path = join(app, name);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, source, 'utf8');
  }

  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await cleanupTempProject(root);
});

const COUNTER =
  "'use client';\n" +
  "import { useState } from 'react';\n" +
  'export default function Counter() {\n' +
  '  const [n, setN] = useState(0);\n' +
  '  return <button onClick={() => setN(n + 1)}>{n}</button>;\n' +
  '}\n';

const SERVER_PAGE = 'export default function Page() {\n  return <p>server</p>;\n}\n';

const NAMED_CLIENT =
  "'use client';\n" +
  'export function NamedCounter() {\n' +
  '  return <button>named</button>;\n' +
  '}\n';

describe('use client directive', () => {
  it('видит директиву в прологе', () => {
    expect(hasUseClientDirective(COUNTER)).toBe(true);
    expect(hasUseClientDirective('"use client";\nexport {};\n')).toBe(true);
    expect(hasUseClientDirective("// header\n'use client';\nexport {};\n")).toBe(true);
  });

  it('не срабатывает на строку внутри кода и на комментарий', () => {
    expect(hasUseClientDirective(SERVER_PAGE)).toBe(false);
    expect(hasUseClientDirective("const x = 'use client';\n")).toBe(false);
    expect(hasUseClientDirective('// клиентский код\nconst x = 1;\n')).toBe(false);
    expect(hasUseClientDirective("import 'react';\n'use client';\n")).toBe(false);
  });

  it('id модуля — путь без расширения', () => {
    expect(clientModuleId('widgets/counter.tsx')).toBe('widgets/counter');
    expect(clientModuleId('page.ts')).toBe('page');
  });
});

describe('клиентский граф в buildPages', () => {
  it('собирает бандл для use client и перечисляет модули', async () => {
    const root = await project({
      'page.tsx': SERVER_PAGE,
      'widgets/counter.tsx': COUNTER,
    });
    const buildDir = join(root, '.angarika/pages');
    const clientDir = join(root, 'public/client');

    const manifest = await buildPages({
      root: join(root, 'app'),
      buildDir,
      pages: [{ route: '/', file: 'app/page.tsx' }],
      clientDir,
    });

    expect(manifest.client).toBeDefined();
    const client = manifest.client;
    if (client === undefined) throw new Error('ожидался клиентский граф');

    expect(client.modules.map((module) => module.id)).toEqual(['widgets/counter']);
    expect(client.modules[0]?.output).toBe('widgets/counter.js');
    expect(client.hash).toMatch(/^[0-9a-f]{64}$/u);

    const bundle = await readFile(join(clientDir, 'widgets/counter.js'), 'utf8');
    expect(bundle).toContain('useState');

    const serverProxy = await readFile(join(buildDir, 'widgets/counter.js'), 'utf8');
    expect(serverProxy).toContain('data-client-module');
    expect(serverProxy).toContain('widgets/counter');
    expect(serverProxy).not.toContain('useState');

    const entry = manifest.pages.find((page) => page.file === 'widgets/counter.tsx');
    expect(entry?.client).toBe(true);
    expect(manifest.pages.find((page) => page.file === 'page.tsx')?.client).toBeUndefined();
  });

  it('не создаёт клиентский граф без use client', async () => {
    const root = await project({ 'page.tsx': SERVER_PAGE });
    const buildDir = join(root, '.angarika/pages');
    const clientDir = join(root, 'public/client');

    const manifest = await buildPages({
      root: join(root, 'app'),
      buildDir,
      pages: [{ route: '/', file: 'app/page.tsx' }],
      clientDir,
    });

    expect(manifest.client).toBeUndefined();
    expect(await readFile(join(buildDir, PAGE_MANIFEST_FILE), 'utf8')).not.toContain('"client"');
  });

  it('пересобирает клиентский граф без старых файлов', async () => {
    const root = await project({
      'widgets/counter.tsx': COUNTER,
      'widgets/toggle.tsx': COUNTER,
    });
    const buildDir = join(root, '.angarika/pages');
    const clientDir = join(root, 'public/client');

    await buildPages({ root: join(root, 'app'), buildDir, clientDir, pages: [] });
    await rm(join(root, 'app/widgets/toggle.tsx'));

    const manifest = await buildPages({ root: join(root, 'app'), buildDir, clientDir, pages: [] });

    expect(manifest.client?.modules.map((module) => module.id)).toEqual(['widgets/counter']);
    await expect(readFile(join(clientDir, 'widgets/toggle.js'), 'utf8')).rejects.toThrow();
  });

  it('проксирует named-экспорты с data-client-export', async () => {
    const root = await project({ 'widgets/named.tsx': NAMED_CLIENT });
    const buildDir = join(root, '.angarika/pages');
    const clientDir = join(root, 'public/client');

    const manifest = await buildPages({
      root: join(root, 'app'),
      buildDir,
      clientDir,
      pages: [],
    });

    expect(manifest.client?.modules.map((module) => module.id)).toEqual(['widgets/named']);
    const serverProxy = await readFile(join(buildDir, 'widgets/named.js'), 'utf8');
    expect(serverProxy).toContain('NamedCounter');
    expect(serverProxy).toContain('data-client-export');
    expect(serverProxy).toContain('data-client-hydrate');
    expect(serverProxy).toContain('"NamedCounter"');

    const proxy = (await import(pathToFileURL(join(buildDir, 'widgets/named.js')).href)) as {
      readonly NamedCounter: (props: Record<string, unknown>) => ReactElement;
    };
    const html = renderToString(createElement(proxy.NamedCounter, {}));
    expect(html).toContain('data-client-hydrate="1"');
    expect(html).toContain('named');
  });

  it('собирает RSC-границу без SSR-копий', async () => {
    const root = await project({ 'widgets/named.tsx': NAMED_CLIENT });
    const buildDir = join(root, '.angarika/pages');

    await buildPages({
      root: join(root, 'app'),
      buildDir,
      clientDir: join(root, 'public/client'),
      pages: [],
    });

    const rscProxy = await readFile(join(buildDir, '__rsc/widgets/named.js'), 'utf8');
    expect(rscProxy).toContain('createClientModuleProxy');
    expect(rscProxy).not.toContain('data-client-module');
    expect(rscProxy).not.toContain('ClientSsr');
    expect(rscProxy).not.toContain('data-client-hydrate');
  });
});
