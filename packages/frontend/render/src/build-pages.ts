import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync, watch } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'esbuild';
import { init as initLexer, parse as parseModule } from 'es-module-lexer';
import { PageBuildError } from './errors.js';
import { renderMarkdown, type MarkdownPage } from './markdown.js';
export { renderMarkdown } from './markdown.js';
import type { PageRoute } from './types.js';

export const PAGE_MANIFEST_FILE = 'manifest.json';

/** Сортировка по UTF-16 code units: результат не зависит от locale. */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

type EsbuildModule = Pick<typeof import('esbuild'), 'build'> &
  Partial<Pick<typeof import('esbuild'), 'transform'>>;

export type LoadEsbuild = () => Promise<EsbuildModule>;

/** Публичный контракт build-tooling: один тип для пакета и CLI-потребителя. */
export interface BuildPagesApi {
  readonly buildPages: (options: BuildPagesOptions) => Promise<PageBuildManifest>;
  readonly watchPages?: (options: WatchPagesOptions) => Promise<void>;
}

/**
 * Что за модуль собрал build.
 *
 * `module` — обычный `.ts`/`.tsx` из `app/` (компоненты, утилиты), который
 * компилируется вместе со страницами, но сам маршрутом не является.
 */
export type PageBuildKind = 'page' | 'layout' | 'markdown' | 'module';

export interface BuildPagesOptions {
  /** Каталог `app/` (или `src/app/`): все `.ts`/`.tsx` и `page.md` внутри собираются. */
  readonly root: string;
  /** Куда писать `.js` и `manifest.json` (`.angarika/pages`). */
  readonly buildDir: string;
  /** Страницы из route-scan: дают route в manifest (не обязательны). */
  readonly pages?: readonly PageRoute[];
  /** Очищать buildDir перед сборкой; по умолчанию да. */
  readonly clean?: boolean;
  /** Инъекция esbuild для тестов; по умолчанию `import('esbuild')`. */
  readonly loadEsbuild?: LoadEsbuild;
  /**
   * Куда писать клиентский граф (`'use client'`). Необязателен: бандл
   * собирается только когда он нужен проекту.
   */
  readonly clientDir?: string;
}

export interface PageBuildEntry {
  /** Исходник относительно корня проекта (`app/products/[id]/page.tsx`). */
  readonly source: string;
  /** Исходник относительно `root` (`products/[id]/page.tsx`). */
  readonly file: string;
  /** Собранный файл относительно buildDir (`products/[id]/page.js`). */
  readonly output: string;
  /** Тип модуля: страница, layout, markdown или вспомогательный модуль. */
  readonly kind: PageBuildKind;
  /** SHA-256 содержимого собранного файла. */
  readonly hash: string;
  /** Маршрут из route-scan, если страница передана в `pages`. */
  readonly route?: string;
  /** Модуль помечен `'use client'`: его место рендерит клиентский граф. */
  readonly client?: true;
}

/**
 * Запись клиентского графа (срез 1 из ADR 0012).
 *
 * `id` — путь исходника относительно `root` без расширения; он попадает в
 * разметку как `data-client-module`, поэтому должен быть стабильным между
 * сборками.
 */
export interface ClientModuleEntry {
  readonly id: string;
  /** Исходник относительно корня проекта. */
  readonly source: string;
  /** Бандл относительно `clientDir`. */
  readonly output: string;
}

export interface ClientBuildSummary {
  /** Куда писать бандлы клиентского графа. */
  readonly clientDir: string;
  readonly modules: readonly ClientModuleEntry[];
  /** SHA-256 всех бандлов: ключ для URL и кеша. */
  readonly hash: string;
}

export interface PageBuildManifest {
  /** Версия формата manifest, не версия пакета. */
  readonly version: 1;
  readonly generator: '@angarika/render';
  /** Версия renderer'а, собравшего файлы. */
  readonly generatorVersion: string;
  /** SHA-256 всех output/hash: один идентификатор сборки. */
  readonly hash: string;
  readonly pages: readonly PageBuildEntry[];
  /** Клиентский граф; отсутствует, если `'use client'` нигде не найден. */
  readonly client?: ClientBuildSummary;
}

interface SourceFile {
  /** Абсолютный путь исходника. */
  readonly path: string;
  /** Путь относительно `root` в posix-форме (`docs/page.md`). */
  readonly relative: string;
  readonly kind: PageBuildKind;
  /** В файле есть директива `'use client'` в прологе. */
  readonly client: boolean;
}

const TS_EXTENSIONS = /\.(?:tsx|ts)$/u;
const ESBUILD_TS_FILTER = /\.(?:tsx|ts)$/;
const PAGE_MARKDOWN_FILE = 'page.md';
const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', '.angarika', 'dist']);

/**
 * `'use client'` в прологе модуля.
 *
 * Учитываются только комментарии и `'use server'` до директивы: строка
 * внутри кода или упоминание в комментарии не делает модуль клиентским.
 */
const USE_CLIENT_DIRECTIVE =
  /^\s*(?:(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|['"]use server['"];?\s*)\s*)*['"]use client['"]/u;

export function hasUseClientDirective(source: string): boolean {
  return USE_CLIENT_DIRECTIVE.test(source);
}

/**
 * Компилирует `app/` в зеркальные `.js` под buildDir.
 *
 * `.ts`/`.tsx` собирает esbuild (optional peer), `page.md` — `marked`:
 * получается ESM-модуль `{ html, title? }` без JSX. `page.md` и `page.tsx`
 * в одном каталоге — ошибка сборки с обоими путями, а не «последний победил».
 *
 * JSX automatic форсируется, чтобы страница не зависела от tsconfig проекта.
 */
export async function buildPages(options: BuildPagesOptions): Promise<PageBuildManifest> {
  const root = resolve(options.root);
  const buildDir = resolve(options.buildDir);
  const projectBase = dirname(root);

  if (isWithin(root, buildDir) || isWithin(buildDir, root)) {
    throw new PageBuildError(
      `buildPages: buildDir (${buildDir}) не должен совпадать с root, ` +
        'находиться внутри него или содержать его — это удалит исходники',
    );
  }

  const sources = await listSources(root, root);
  const conflict = findPageConflict(sources, projectBase);

  // Конфликт проверяется до rm: старая сборка остаётся рабочей, пока автор
  // не уберёт один из файлов страницы.
  if (conflict !== undefined) throw new PageBuildError(conflict);

  if (options.clean !== false) await rm(buildDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });

  const compiled = sources.filter((source) => TS_EXTENSIONS.test(source.relative));
  const markdown = sources.filter((source) => source.kind === 'markdown');
  const clientDir = options.clientDir === undefined ? undefined : resolve(options.clientDir);
  const clientSources = sources.filter((source) => source.client);

  if (clientSources.length > 0) {
    await buildClientSsrModules(clientSources, buildDir, root, projectBase, options);
  }

  if (compiled.length > 0) {
    let esbuild: EsbuildModule;

    try {
      esbuild = await (options.loadEsbuild ?? defaultLoadEsbuild)();
    } catch (error) {
      if (error instanceof PageBuildError) throw error;
      throw new PageBuildError(
        'esbuild недоступен: установите его в проекте (npm i -D esbuild) — ' +
          'без него сборка страниц невозможна',
        { cause: error },
      );
    }

    try {
      await esbuild.build({
        entryPoints: compiled.map((source) => source.path),
        outdir: buildDir,
        outbase: root,
        entryNames: '[dir]/[name]',
        bundle: false,
        format: 'esm',
        platform: 'node',
        target: 'node24',
        jsx: 'automatic',
        jsxImportSource: 'react',
        sourcemap: false,
        logLevel: 'silent',
        absWorkingDir: projectBase,
        plugins: [clientProxyPlugin(clientSources, esbuild)],
      });
    } catch (error) {
      throw new PageBuildError(`esbuild не смог собрать страницы: ${describeEsbuildError(error)}`, {
        cause: error,
      });
    }

    if (clientSources.length > 0) {
      try {
        await esbuild.build({
          entryPoints: compiled.map((source) => source.path),
          outdir: join(buildDir, '__rsc'),
          outbase: root,
          entryNames: '[dir]/[name]',
          bundle: false,
          format: 'esm',
          platform: 'node',
          target: 'node24',
          jsx: 'automatic',
          jsxImportSource: 'react',
          sourcemap: false,
          logLevel: 'silent',
          absWorkingDir: projectBase,
          plugins: [clientProxyPlugin(clientSources, esbuild, 'rsc')],
        });
      } catch (error) {
        throw new PageBuildError(
          `esbuild не смог собрать RSC-границу: ${describeEsbuildError(error)}`,
          { cause: error },
        );
      }
    }
  }

  for (const source of markdown) {
    const page = await renderMarkdownSource(source.path);
    const outputPath = resolve(buildDir, outputRelative(source));
    // esbuild создаёт каталоги только для TSX; markdown-страница может быть
    // единственной в своей папке.
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, markdownModule(page, source), 'utf8');
  }

  let client: ClientBuildSummary | undefined;

  if (clientDir !== undefined && clientSources.length > 0) {
    client = await buildClientGraph(clientSources, clientDir, root, projectBase, options);
  }

  const routeBySource = routeIndex(options.pages ?? [], projectBase);
  const entries: PageBuildEntry[] = [];

  for (const source of sources) {
    const output = outputRelative(source);
    const outputPath = resolve(buildDir, output);
    const hash = await hashFile(outputPath);
    const sourceRelativeProject = relative(projectBase, source.path).replaceAll(sep, '/');
    const route = routeBySource.get(sourceRelativeProject);

    entries.push({
      source: sourceRelativeProject,
      file: source.relative,
      output,
      kind: source.kind,
      hash,
      ...(route === undefined ? {} : { route }),
      ...(source.client ? { client: true as const } : {}),
    });
  }

  entries.sort((left, right) => compareCodeUnits(left.source, right.source));

  const manifest: PageBuildManifest = {
    version: 1,
    generator: '@angarika/render',
    generatorVersion: packageVersion(),
    hash: createHash('sha256')
      .update(entries.map((entry) => `${entry.output}:${entry.hash}`).join('\n'))
      .digest('hex'),
    pages: entries,
    ...(client === undefined ? {} : { client }),
  };

  await writeFile(
    join(buildDir, PAGE_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  return manifest;
}

/**
 * Серверная замена `'use client'`-модуля: default-импорт получает компонент,
 * который рендерит placeholder `data-client-module`, а не исполняет клиентский
 * код на сервере.
 *
 * Экспорты проксируются поимённо: `import { Counter }` получает placeholder
 * с `data-client-export="Counter"`. Значения-не-компоненты тоже становятся
 * placeholder'ами — это ограничение среза.
 */
async function buildClientSsrModules(
  sources: readonly SourceFile[],
  buildDir: string,
  root: string,
  projectBase: string,
  options: BuildPagesOptions,
): Promise<void> {
  let esbuild: EsbuildModule;
  try {
    esbuild = await (options.loadEsbuild ?? defaultLoadEsbuild)();
  } catch (error) {
    if (error instanceof PageBuildError) throw error;
    throw new PageBuildError(
      'esbuild недоступен: установите его в проекте (npm i -D esbuild) — ' +
        'без него SSR клиентских модулей невозможен',
      { cause: error },
    );
  }

  try {
    await esbuild.build({
      entryPoints: sources.map((source) => source.path),
      outdir: join(buildDir, '__client'),
      outbase: root,
      entryNames: '[dir]/[name]',
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node24',
      jsx: 'automatic',
      jsxImportSource: 'react',
      external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime'],
      sourcemap: false,
      logLevel: 'silent',
      absWorkingDir: projectBase,
    });
  } catch (error) {
    throw new PageBuildError(
      `esbuild не смог собрать SSR-копии клиентских модулей: ${describeEsbuildError(error)}`,
      { cause: error },
    );
  }
}

function clientProxyPlugin(
  clientSources: readonly SourceFile[],
  esbuild: EsbuildModule,
  mode: 'ssr' | 'rsc' = 'ssr',
): Plugin {
  const byPath = new Map(clientSources.map((source) => [resolve(source.path), source] as const));

  return {
    name: 'angarika-client-proxy',
    setup(build) {
      build.onLoad({ filter: ESBUILD_TS_FILTER }, async (args) => {
        const source = byPath.get(resolve(args.path));
        if (source === undefined) return null;
        const output = outputRelative(source);
        const ssrImport =
          mode === 'rsc'
            ? undefined
            : relative(dirname(output), join('__client', output)).replaceAll('\\', '/');
        const named = await clientExportNames(source.path, esbuild);
        return {
          contents:
            mode === 'rsc'
              ? rscClientReferenceModule(clientModuleId(source.relative), named)
              : clientProxyModule(
                  clientModuleId(source.relative),
                  named,
                  ssrImport === undefined
                    ? undefined
                    : ssrImport.startsWith('.')
                      ? ssrImport
                      : `./${ssrImport}`,
                ),
          loader: 'js',
          resolveDir: dirname(args.path),
        };
      });
    },
  };
}

let lexerReady: Promise<void> | undefined;

async function clientExportNames(path: string, esbuild: EsbuildModule): Promise<readonly string[]> {
  lexerReady ??= initLexer;
  await lexerReady;
  try {
    const source = await readFile(path, 'utf8');
    // Лексер не понимает JSX/TS: сначала снимаем типы и JSX тем же esbuild.
    const code =
      esbuild.transform === undefined
        ? source
        : (
            await esbuild.transform(source, {
              loader: path.endsWith('.tsx') ? 'tsx' : 'ts',
              jsx: 'automatic',
              format: 'esm',
              target: 'es2022',
              sourcemap: false,
            })
          ).code;
    const [, exports] = parseModule(code);
    return exports
      .map((entry) => entry.n)
      .filter((name) => name !== 'default' && /^[A-Za-z_$][\w$]*$/u.test(name));
  } catch {
    return [];
  }
}

/**
 * ESM-прокси без импорта из `@angarika/render`: react + SSR-копия компонента.
 *
 * SSR-копия даёт осмысленный HTML до гидратации; разметка помечена
 * `data-client-hydrate="1"`, чтобы клиент выбрал `hydrateRoot`.
 */
function clientProxyModule(
  id: string,
  named: readonly string[],
  ssrImport: string | undefined,
): string {
  const withSsr = ssrImport !== undefined;
  const lines = [
    "import { createElement } from 'react';",
    ...(withSsr ? [`import * as ClientSsr from ${JSON.stringify(ssrImport)};`] : []),
    `const moduleId = ${JSON.stringify(id)};`,
    'function serialize(value) {',
    "  if (value === null || typeof value !== 'object') {",
    "    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {",
    "      throw new TypeError('Пропсы клиентского компонента: ' + typeof value + ' не сериализуется');",
    '    }',
    '    return value;',
    '  }',
    '  if (Array.isArray(value)) return value.map(serialize);',
    "  if (value.__angarika === 'action' && typeof value.name === 'string') return { __angarika: 'action', name: value.name };",
    "  if (value instanceof Date) return { __angarika: 'date', value: value.toISOString() };",
    "  if (value.$$typeof === Symbol.for('react.element') || value.$$typeof === Symbol.for('react.transitional.element')) {",
    "    if (typeof value.type !== 'string') {",
    "      throw new TypeError('Пропсы клиентского компонента: children-компонент требует Flight');",
    '    }',
    '    const props = {};',
    '    const raw = value.props || {};',
    '    for (const key of Object.keys(raw)) {',
    "      if (key === 'children') continue;",
    '      props[key] = serialize(raw[key]);',
    '    }',
    '    const rawChildren = raw.children === undefined ? [] : (Array.isArray(raw.children) ? raw.children : [raw.children]);',
    "    return { __angarika: 'element', type: value.type, key: value.key ?? null, props, children: rawChildren.map(serialize) };",
    '  }',
    '  const proto = Object.getPrototypeOf(value);',
    '  if (proto !== Object.prototype && proto !== null) {',
    "    throw new TypeError('Пропсы клиентского компонента: несериализуемый объект');",
    '  }',
    '  const result = {};',
    '  for (const key of Object.keys(value)) result[key] = serialize(value[key]);',
    '  return result;',
    '}',
    'function placeholderElement(props, exportName, children) {',
    '  const serialized = JSON.stringify(serialize(props));',
    '  const attributes = {',
    "    'data-client-module': moduleId,",
    "    'data-client-props': serialized,",
    '    suppressHydrationWarning: true,',
    '  };',
    "  if (exportName !== undefined) attributes['data-client-export'] = exportName;",
    ...(withSsr ? ["  attributes['data-client-hydrate'] = '1';"] : []),
    "  return createElement('div', attributes, children);",
    '}',
    'export default function ClientModuleProxy(props) {',
    withSsr
      ? '  return placeholderElement(props, undefined, createElement(ClientSsr.default, props));'
      : '  return placeholderElement(props, undefined, null);',
    '}',
  ];

  for (const name of named) {
    lines.push(
      `export function ${name}(props) {`,
      withSsr
        ? `  return placeholderElement(props, ${JSON.stringify(name)}, createElement(ClientSsr.${name}, props));`
        : `  return placeholderElement(props, ${JSON.stringify(name)}, null);`,
      '}',
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Модуль-ссылка для RSC-сборки: React Flight сам сериализует клиентский
 * компонент, а браузер резолвит его через манифест и webpack-шим роутера.
 */
function rscClientReferenceModule(id: string, named: readonly string[]): string {
  const lines = [
    "import { createClientModuleProxy } from 'react-server-dom-webpack/server';",
    `const moduleProxy = createClientModuleProxy(${JSON.stringify(id)});`,
    'export default moduleProxy.default;',
  ];
  for (const name of named) lines.push(`export const ${name} = moduleProxy.${name};`);
  return `${lines.join('\n')}\n`;
}

/**
 * Клиентский граф: каждый `'use client'`-модуль — отдельный бандл для браузера.
 *
 * `bundle: true`, чтобы клиентский код не зависел от серверных импортов;
 * `react`/`react-dom` остаются внешними (их подключает приложение), а
 * `format: 'esm'` даёт совместимость с `<script type="module">`.
 */
async function buildClientGraph(
  sources: readonly SourceFile[],
  clientDir: string,
  root: string,
  projectBase: string,
  options: BuildPagesOptions,
): Promise<ClientBuildSummary> {
  if (isWithin(root, clientDir) || isWithin(clientDir, root)) {
    throw new PageBuildError(
      `buildPages: clientDir (${clientDir}) не должен совпадать с root, ` +
        'находиться внутри него или содержать его — это удалит исходники',
    );
  }

  let esbuild: EsbuildModule;

  try {
    esbuild = await (options.loadEsbuild ?? defaultLoadEsbuild)();
  } catch (error) {
    if (error instanceof PageBuildError) throw error;
    throw new PageBuildError(
      'esbuild недоступен: установите его в проекте (npm i -D esbuild) — ' +
        'без него клиентский граф не собрать',
      { cause: error },
    );
  }

  await rm(clientDir, { recursive: true, force: true });
  await mkdir(clientDir, { recursive: true });

  try {
    await esbuild.build({
      entryPoints: sources.map((source) => source.path),
      outdir: clientDir,
      outbase: root,
      entryNames: '[dir]/[name]',
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      jsx: 'automatic',
      jsxImportSource: 'react',
      external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
      sourcemap: false,
      logLevel: 'silent',
      absWorkingDir: projectBase,
    });
  } catch (error) {
    throw new PageBuildError(
      `esbuild не смог собрать клиентский граф: ${describeEsbuildError(error)}`,
      { cause: error },
    );
  }

  const modules: ClientModuleEntry[] = [];

  for (const source of sources) {
    const output = source.relative.replace(/\.(?:tsx|ts)$/u, '.js');
    modules.push({
      id: clientModuleId(source.relative),
      source: relative(projectBase, source.path).replaceAll(sep, '/'),
      output,
    });
  }

  modules.sort((left, right) => compareCodeUnits(left.id, right.id));
  const hashes: string[] = [];

  for (const entry of modules) {
    hashes.push(`${entry.id}:${await hashFile(resolve(clientDir, entry.output))}`);
  }

  return {
    clientDir: relative(projectBase, clientDir).replaceAll(sep, '/'),
    modules,
    hash: createHash('sha256').update(hashes.join('\n')).digest('hex'),
  };
}

/** Стабильный id клиентского модуля: путь относительно `app/` без расширения. */
export function clientModuleId(relativeSource: string): string {
  return relativeSource.replace(/\.(?:tsx|ts)$/u, '');
}

async function defaultLoadEsbuild(): Promise<EsbuildModule> {
  try {
    return await import('esbuild');
  } catch (error) {
    throw new PageBuildError(
      'esbuild недоступен: установите его в проекте (npm i -D esbuild) — ' +
        'без него сборка страниц невозможна',
      { cause: error },
    );
  }
}

async function renderMarkdownSource(path: string): Promise<MarkdownPage> {
  let source: string;

  try {
    source = await readFile(path, 'utf8');
  } catch (error) {
    throw new PageBuildError(`Не удалось прочитать markdown-страницу: ${path}`, { cause: error });
  }

  try {
    return renderMarkdown(source);
  } catch (error) {
    throw new PageBuildError(
      `Не удалось собрать markdown-страницу ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** ESM без JSX: runtime получает готовый HTML, а не React-элемент. */
function markdownModule(page: MarkdownPage, source: SourceFile): string {
  const lines = [
    `// Сгенерировано @angarika/render из ${source.relative}: не редактируйте вручную.`,
    `const html = ${JSON.stringify(page.html)};`,
  ];

  if (page.title !== undefined) lines.push(`const title = ${JSON.stringify(page.title)};`);

  lines.push('export { html };');
  if (page.title !== undefined) lines.push('export { title };');

  return `${lines.join('\n')}\n`;
}

async function isClientModule(path: string): Promise<boolean> {
  try {
    return hasUseClientDirective(await readFile(path, 'utf8'));
  } catch {
    return false;
  }
}

async function listSources(root: string, directory: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return files;
    throw error;
  }

  for (const entry of entries.sort((left, right) => compareCodeUnits(left.name, right.name))) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      files.push(...(await listSources(root, path)));
      continue;
    }

    if (!entry.isFile()) continue;

    const kind = kindOf(entry.name);
    if (kind === null) continue;

    const relativePath = relative(root, path).replaceAll(sep, '/');
    const client = kind !== 'markdown' && (await isClientModule(path));
    files.push({ path, relative: relativePath, kind, client });
  }

  return files;
}

/** Собранный файл относительно buildDir: зеркальная структура, расширение `.js`. */
function outputRelative(source: SourceFile): string {
  return source.relative.replace(/\.(?:tsx|ts|md)$/u, '.js');
}

function kindOf(name: string): PageBuildKind | null {
  if (name === PAGE_MARKDOWN_FILE) return 'markdown';
  if (name.endsWith('.d.ts')) return null;
  if (/\.(?:test|spec)\.(?:tsx|ts)$/u.test(name)) return null;
  if (!TS_EXTENSIONS.test(name)) return null;
  if (name === 'page.tsx' || name === 'page.ts') return 'page';
  if (name === 'layout.tsx' || name === 'layout.ts') return 'layout';

  return 'module';
}

function findPageConflict(sources: readonly SourceFile[], projectBase: string): string | undefined {
  const groups = new Map<string, { markdown?: SourceFile; code?: SourceFile }>();

  for (const source of sources) {
    if (source.kind !== 'page' && source.kind !== 'markdown') continue;

    const slash = source.relative.lastIndexOf('/');
    const directory = slash < 0 ? '' : source.relative.slice(0, slash);
    const group = groups.get(directory) ?? {};

    if (source.kind === 'markdown') group.markdown = source;
    else group.code = source;
    groups.set(directory, group);
  }

  for (const group of groups.values()) {
    if (group.markdown !== undefined && group.code !== undefined) {
      return (
        'page.md и page.tsx в одном каталоге — конфликт сборки страниц: ' +
        `${projectDisplay(group.markdown.path, projectBase)} и ` +
        `${projectDisplay(group.code.path, projectBase)}. Оставьте один файл страницы.`
      );
    }
  }

  return undefined;
}

function projectDisplay(path: string, projectBase: string): string {
  return relative(projectBase, path).replaceAll(sep, '/');
}

export interface WatchPagesOptions extends BuildPagesOptions {
  /** Сигнал остановки: watcher закрывается после текущей сборки. */
  readonly signal?: AbortSignal;
  /** Debounce между изменениями, мс. */
  readonly debounceMs?: number;
  /** Инъекция fs.watch для тестов fallback. */
  readonly watchFactory?: typeof watch;
  /** Успешная пересборка. */
  readonly onBuild?: (manifest: PageBuildManifest) => void;
  /** Ошибка сборки; watcher продолжает работу. */
  readonly onError?: (error: unknown) => void;
}

/**
 * Watch-режим `pages:build`: watcher ставится до первой сборки, поэтому
 * правки во время начальной компиляции не теряются. Сборки сериализованы,
 * ошибки не убивают watcher, abort ждёт текущую сборку.
 */
export async function watchPages(options: WatchPagesOptions): Promise<void> {
  if (isAborted(options.signal)) return;

  const root = resolve(options.root);
  const debounceMs = options.debounceMs ?? 100;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;
  let active: Promise<void> | undefined;
  let finished = false;
  let resolveDone: (() => void) | undefined;
  let watcher: ReturnType<typeof watch> | undefined;
  let poller: ReturnType<typeof setInterval> | undefined;

  const perform = async (): Promise<void> => {
    do {
      pending = false;
      try {
        const manifest = await buildPages(options);
        options.onBuild?.(manifest);
      } catch (error) {
        options.onError?.(error);
      }
      // pending может стать true из schedule(), пока await выше не завершён.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    } while (pending);
  };

  const build = (): Promise<void> => {
    if (running) {
      pending = true;
      return active ?? Promise.resolve();
    }

    running = true;
    active = perform().finally(() => {
      running = false;
    });
    return active;
  };

  const schedule = (): void => {
    if (finished) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void build();
    }, debounceMs);
  };

  const stop = (): void => {
    if (finished) return;
    finished = true;
    if (timer !== undefined) clearTimeout(timer);
    if (poller !== undefined) clearInterval(poller);
    watcher?.close();
    const done = (): void => resolveDone?.();
    if (active === undefined) done();
    else void active.finally(done);
  };

  const watchImpl = options.watchFactory ?? watch;

  try {
    watcher = watchImpl(root, { recursive: true }, (_event, file) => {
      if (file === null) {
        schedule();
        return;
      }

      if (/\.(tsx?|js|md)$/u.test(file)) schedule();
    });
    watcher.on('close', stop);
  } catch {
    // Windows/старые ФС без recursive watch: polling по mtime/size.
    let previous = await snapshot(root);
    poller = setInterval(
      () => {
        void (async () => {
          const next = await snapshot(root);
          if (next !== previous) {
            previous = next;
            schedule();
          }
        })();
      },
      Math.max(200, debounceMs),
    );
  }

  try {
    await build();
  } catch (error) {
    options.onError?.(error);
  }

  if (isAborted(options.signal)) {
    stop();
    return;
  }

  await new Promise<void>((resolveWatch) => {
    resolveDone = resolveWatch;
    options.signal?.addEventListener('abort', stop, { once: true });
    if (finished) resolveWatch();
  });
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

async function snapshot(root: string): Promise<string> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && /\.(tsx?|js|md)$/u.test(entry.name));
    const stats = await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const info = await stat(path);
        return `${path}:${String(info.mtimeMs)}:${String(info.size)}`;
      }),
    );
    return stats.sort().join('\n');
  } catch {
    return '';
  }
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function routeIndex(pages: readonly PageRoute[], projectBase: string): ReadonlyMap<string, string> {
  const routes = new Map<string, string>();

  for (const page of pages) {
    const absolute = isAbsolute(page.file) ? page.file : resolve(process.cwd(), page.file);
    const key = relative(projectBase, absolute).replaceAll(sep, '/');
    routes.set(key, page.route);
    // route-scan отдаёт file относительно корня проекта и не зависит от cwd,
    // поэтому тот же ключ пробуем напрямую (`app/...`).
    routes.set(page.file.replaceAll('\\', '/').replace(/^\.\//u, ''), page.route);
  }

  return routes;
}

async function hashFile(path: string): Promise<string> {
  let content: Buffer;

  try {
    content = await readFile(path);
  } catch (error) {
    throw new PageBuildError(`esbuild не создал ожидаемый файл: ${path}`, { cause: error });
  }

  return createHash('sha256').update(content).digest('hex');
}

function packageVersion(): string {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    );

    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      const version = (parsed as { version?: unknown }).version;
      if (typeof version === 'string') return version;
    }
  } catch {
    // Версия — метаданные manifest: без неё сборка остаётся валидной.
  }

  return '0.0.0';
}

function describeEsbuildError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'errors' in error) {
    const errors = (error as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) {
      return errors
        .map((item: unknown) => {
          if (typeof item === 'object' && item !== null && 'text' in item) {
            const text = (item as { text?: unknown }).text;
            if (typeof text === 'string') return text;
          }
          return String(item);
        })
        .join('; ');
    }
  }

  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}
