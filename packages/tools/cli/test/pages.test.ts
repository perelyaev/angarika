import { afterEach, describe, expect, it } from 'vitest';
import { CliError } from '../src/errors.js';
import {
  buildProjectPages,
  countBuiltPages,
  projectDeclaresRenderPackage,
  watchProjectPages,
} from '../src/pages.js';
import {
  createTempDir,
  removeTempDirs,
  writeFileIn,
  writeFixturePackage,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

describe('pages:build helper', () => {
  it('видит @angarika/render-react в dependencies/devDependencies', () => {
    expect(
      projectDeclaresRenderPackage({ dependencies: { '@angarika/render-react': '^1.8.4' } }),
    ).toBe(true);
    expect(
      projectDeclaresRenderPackage({ devDependencies: { '@angarika/render-react': '^1.8.4' } }),
    ).toBe(true);
    expect(projectDeclaresRenderPackage({ dependencies: { '@angarika/core': '^1.8.4' } })).toBe(
      false,
    );
  });

  it('watchProjectPages достаёт watchPages из пакета (шов CLI → лоадер)', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFileIn(
      directory,
      'app/page.tsx',
      'export default function Page() { return null; }\n',
    );
    await writeFixturePackage(directory, '@angarika/render-react', {
      'build-pages.js':
        'export function buildPages() { return Promise.resolve({ pages: [] }); }\n' +
        'export function watchPages(options) {\n' +
        '  globalThis.__watchClean = options.clean;\n' +
        '  options.onBuild({ pages: [] });\n' +
        '  if (options.signal.aborted) return Promise.resolve();\n' +
        '  return new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));\n' +
        '}\n',
    });

    const controller = new AbortController();
    let builds = 0;
    const done = watchProjectPages(
      directory,
      { root: 'app', buildDir: '.pages' },
      {
        signal: controller.signal,
        onBuild: () => {
          builds += 1;
          controller.abort();
        },
      },
    );

    await done;
    expect(builds).toBe(1);
    expect((globalThis as Record<string, unknown>).__watchClean).toBe(false);
  });
  it('даёт действие, если renderer не установлен', async () => {
    const directory = await createTempDir();

    await expect(buildProjectPages(directory)).rejects.toBeInstanceOf(CliError);
    await expect(buildProjectPages(directory)).rejects.toThrow(/@angarika\/render-react/u);
  });

  it('передаёт page.md в buildPages для markdown-страниц', async () => {
    const directory = await createTempDir();
    await writeFileIn(directory, 'app/docs/page.md', '# Docs\n');
    await writeFixturePackage(directory, '@angarika/render-react', {
      'build-pages.js':
        'export function buildPages(options) { return Promise.resolve({ hash: "h", pages: options.pages.map((page) => ({ ...page, source: page.file, output: "docs/page.js", kind: "markdown", hash: "e" })) }); }\n',
    });

    const manifest = await buildProjectPages(directory);

    expect(manifest.pages[0]).toMatchObject({
      route: '/docs',
      file: 'app/docs/page.md',
      kind: 'markdown',
    });
    expect(countBuiltPages(manifest.pages)).toBe(1);
  });
});

it('невалидный ответ build-pages — ошибка, не пустой manifest', async () => {
  const directory = await createTempDir();
  await writeFileIn(directory, 'app/page.tsx', 'export default function Page() { return null; }\n');
  await writeFixturePackage(directory, '@angarika/render-react', {
    'build-pages.js':
      'export function buildPages() { return Promise.resolve("not-a-manifest"); }\n',
  });

  await expect(buildProjectPages(directory)).rejects.toBeInstanceOf(CliError);
  await expect(buildProjectPages(directory)).rejects.toThrow(/не объект manifest/u);
});

it('manifest без pages — CliError, а не TypeError из countBuiltPages', async () => {
  const directory = await createTempDir();
  await writeFileIn(directory, 'app/page.tsx', 'export default function Page() { return null; }\n');
  await writeFixturePackage(directory, '@angarika/render-react', {
    'build-pages.js': 'export function buildPages() { return Promise.resolve({ hash: "h" }); }\n',
  });

  await expect(buildProjectPages(directory)).rejects.toBeInstanceOf(CliError);
  await expect(buildProjectPages(directory)).rejects.toThrow(/manifest\.pages/u);
});

it('manifest с не-массивом pages — CliError', async () => {
  const directory = await createTempDir();
  await writeFileIn(directory, 'app/page.tsx', 'export default function Page() { return null; }\n');
  await writeFixturePackage(directory, '@angarika/render-react', {
    'build-pages.js':
      'export function buildPages() { return Promise.resolve({ hash: "h", pages: "x" }); }\n',
  });

  await expect(buildProjectPages(directory)).rejects.toBeInstanceOf(CliError);
});
