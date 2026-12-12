import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync, watch } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PageBuildError } from './errors.js';
import type { PageRoute } from './types.js';

export const PAGE_MANIFEST_FILE = 'manifest.json';

type EsbuildModule = Pick<typeof import('esbuild'), 'build'>;

export type LoadEsbuild = () => Promise<EsbuildModule>;

export interface BuildPagesOptions {
  /** Каталог `app/` (или `src/app/`): все `.ts`/`.tsx` внутри компилируются. */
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
  /** Собранный файл относительно buildDir (`products/[id]/page.js`). */
  readonly output: string;
  /** SHA-256 содержимого собранного файла. */
  readonly hash: string;
  /** Маршрут из route-scan, если страница передана в `pages`. */
  readonly route?: string;
}

export interface PageBuildManifest {
  /** Версия формата manifest, не версия пакета. */
  readonly version: 1;
  readonly generator: '@angarika/render-react';
  /** Версия renderer'а, собравшего файлы. */
  readonly generatorVersion: string;
  /** SHA-256 всех output/hash: один идентификатор сборки. */
  readonly hash: string;
  readonly pages: readonly PageBuildEntry[];
}

const BUILD_EXTENSIONS = /\.(?:tsx|ts)$/u;
const IGNORED_DIRECTORIES = new Set(['node_modules', '.git', '.angarika', 'dist']);

/**
 * Компилирует все `.ts`/`.tsx` из `app/` в зеркальные `.js` под buildDir.
 *
 * esbuild — optional peer: runtime renderer (`@angarika/render-react`) его не
 * импортирует, а этот модуль грузит его только при сборке. JSX automatic
 * форсируется, чтобы страница не зависела от tsconfig проекта.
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

  const sources = await listSources(root);

  if (options.clean !== false) await rm(buildDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });

  if (sources.length > 0) {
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
        entryPoints: sources,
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

  const routeBySource = routeIndex(options.pages ?? [], projectBase);
  const entries: PageBuildEntry[] = [];

  for (const source of sources) {
    const sourceRelativeRoot = relative(root, source).replaceAll(sep, '/');
    const outputRelative = sourceRelativeRoot.replace(BUILD_EXTENSIONS, '.js');
    const outputPath = resolve(buildDir, outputRelative);
    const hash = await hashFile(outputPath);
    const sourceRelativeProject = relative(projectBase, source).replaceAll(sep, '/');
    const route = routeBySource.get(sourceRelativeProject);

    entries.push({
      source: sourceRelativeProject,
      output: outputRelative,
      hash,
      ...(route === undefined ? {} : { route }),
    });
  }

  entries.sort((left, right) => left.source.localeCompare(right.source));

  const manifest: PageBuildManifest = {
    version: 1,
    generator: '@angarika/render-react',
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

async function listSources(directory: string): Promise<string[]> {
  const files: string[] = [];

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return files;
    throw error;
  }

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      files.push(...(await listSources(path)));
      continue;
    }

    if (!entry.isFile() || !BUILD_EXTENSIONS.test(entry.name)) continue;
    if (entry.name.endsWith('.d.ts')) continue;
    if (/\.(?:test|spec)\.(?:tsx|ts)$/u.test(entry.name)) continue;

    files.push(path);
  }

  return files;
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

      if (/\.(tsx?|js)$/u.test(file)) schedule();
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
    const files = entries.filter((entry) => entry.isFile() && /\.(tsx?|js)$/u.test(entry.name));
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
