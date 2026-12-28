import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync, watch } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PageBuildError } from './errors.js';
import { renderMarkdown, type MarkdownPage } from './markdown.js';
export { renderMarkdown } from './markdown.js';
import type { PageRoute } from './types.js';

export const PAGE_MANIFEST_FILE = 'manifest.json';

/** Сортировка по UTF-16 code units: результат не зависит от locale. */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

type EsbuildModule = Pick<typeof import('esbuild'), 'build'>;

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
}

interface SourceFile {
  /** Абсолютный путь исходника. */
  readonly path: string;
  /** Путь относительно `root` в posix-форме (`docs/page.md`). */
  readonly relative: string;
  readonly kind: PageBuildKind;
}

const TS_EXTENSIONS = /\.(?:tsx|ts)$/u;
const PAGE_MARKDOWN_FILE = 'page.md';
const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', '.angarika', 'dist']);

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
      });
    } catch (error) {
      throw new PageBuildError(`esbuild не смог собрать страницы: ${describeEsbuildError(error)}`, {
        cause: error,
      });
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
  };

  await writeFile(
    join(buildDir, PAGE_MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  return manifest;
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

    files.push({ path, relative: relative(root, path).replaceAll(sep, '/'), kind });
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
