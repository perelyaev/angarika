import { dirname, join, resolve } from 'node:path';
import { CliError } from './errors.js';
import { isRecord } from './util.js';
import { directoryExists, readJsonFile, type ProjectManifest } from './project.js';
import { findProjectPackageManifest, importPackageModule } from './packages.js';
import { scanRoutes } from './route-scan.js';

export const RENDER_REACT_PACKAGE = '@angarika/render-react';
export const DEFAULT_PAGES_ROOT = 'app';
export const DEFAULT_PAGES_BUILD_DIR = '.angarika/pages';

const PAGE_FILE = /(?:^|\/)(?:page\.(?:tsx|ts|md)|[^/]+\.page\.(?:tsx|ts))$/u;

export interface PagesBuildOptions {
  /** Каталог приложения относительно проекта; по умолчанию `app`. */
  readonly root?: string;
  /** Каталог сборки относительно проекта; по умолчанию `.angarika/pages`. */
  readonly buildDir?: string;
}

export interface PageBuildEntryLike {
  readonly source: string;
  readonly output: string;
  readonly file?: string;
  readonly kind?: string;
  readonly hash: string;
  readonly route?: string;
}

export interface PageBuildManifestLike {
  readonly version?: number;
  readonly generatorVersion?: string;
  readonly hash?: string;
  readonly pages?: readonly PageBuildEntryLike[];
}

interface BuildPagesModule {
  readonly buildPages: (options: {
    readonly root: string;
    readonly buildDir: string;
    readonly pages: readonly { readonly route: string; readonly file: string }[];
  }) => Promise<unknown>;
  readonly watchPages?: (options: {
    readonly root: string;
    readonly buildDir: string;
    readonly pages: readonly { readonly route: string; readonly file: string }[];
    readonly signal?: AbortSignal;
    readonly onBuild?: (manifest: unknown) => void;
    readonly onError?: (error: unknown) => void;
  }) => Promise<void>;
}

/** Пакет объявлен в проекте (не просто найден выше по дереву). */
export function projectDeclaresRenderPackage(manifest: Record<string, unknown>): boolean {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const value = manifest[field];
    if (isRecord(value) && value[RENDER_REACT_PACKAGE] !== undefined) return true;
  }

  return false;
}

/**
 * Собирает страницы через `@angarika/render-react/build-pages`.
 *
 * CLI не зависит от React/renderer статически: модуль берётся из node_modules
 * проекта, поэтому backend-пакет остаётся без UI-рантайма.
 */
export async function buildProjectPages(
  projectDir: string,
  options: PagesBuildOptions = {},
): Promise<PageBuildManifestLike> {
  const buildPagesModule = await loadBuildPagesModule(projectDir);
  const root = options.root ?? DEFAULT_PAGES_ROOT;
  const buildDir = options.buildDir ?? DEFAULT_PAGES_BUILD_DIR;
  const scanned = await scanRoutes(projectDir);
  const pages = scanned.routes
    .filter((row) => PAGE_FILE.test(row.file))
    .map((row) => ({ route: row.route, file: row.file }));

  let result: unknown;

  try {
    result = await buildPagesModule.buildPages({
      root: resolve(projectDir, root),
      buildDir: resolve(projectDir, buildDir),
      pages,
    });
  } catch (error) {
    throw new CliError(`pages:build: ${error instanceof Error ? error.message : String(error)}`);
  }

  return isRecord(result) ? result : {};
}

/** Watch-режим: первая сборка + пересборка по изменениям app/. */
export async function watchProjectPages(
  projectDir: string,
  options: PagesBuildOptions,
  callbacks: {
    readonly signal?: AbortSignal;
    readonly onBuild?: (manifest: PageBuildManifestLike) => void;
    readonly onError?: (error: unknown) => void;
  } = {},
): Promise<void> {
  const buildPagesModule = await loadBuildPagesModule(projectDir);
  if (buildPagesModule.watchPages === undefined) {
    throw new CliError(
      `pages:build: ${RENDER_REACT_PACKAGE}/build-pages не экспортирует watchPages(); ` +
        'обновите пакет',
    );
  }

  const root = options.root ?? DEFAULT_PAGES_ROOT;
  const buildDir = options.buildDir ?? DEFAULT_PAGES_BUILD_DIR;
  const scanned = await scanRoutes(projectDir);
  const pages = scanned.routes
    .filter((row) => PAGE_FILE.test(row.file))
    .map((row) => ({ route: row.route, file: row.file }));

  await buildPagesModule.watchPages({
    root: resolve(projectDir, root),
    buildDir: resolve(projectDir, buildDir),
    pages,
    ...(callbacks.signal === undefined ? {} : { signal: callbacks.signal }),
    onBuild: (manifest) => {
      callbacks.onBuild?.(isRecord(manifest) ? manifest : {});
    },
    onError: (error) => {
      callbacks.onError?.(error);
    },
  });
}

/** Для `angarika build`: собирает страницы только если пакет заявлен в проекте. */
export async function buildProjectPagesIfDeclared(
  project: ProjectManifest,
): Promise<PageBuildManifestLike | null> {
  if (!projectDeclaresRenderPackage(project.manifest)) return null;
  if (!(await directoryExists(join(project.dir, DEFAULT_PAGES_ROOT)))) return null;

  return buildProjectPages(project.dir);
}

/**
 * Число собранных страниц: manifest содержит и layout/вспомогательные модули,
 * поэтому считаем только `page`/`markdown`. Старый manifest без `kind`
 * считается страничным (обратная совместимость с renderer до 1.9.5).
 */
export function countBuiltPages(entries: readonly PageBuildEntryLike[]): number {
  return entries.filter(
    (entry) => entry.kind === undefined || entry.kind === 'page' || entry.kind === 'markdown',
  ).length;
}

async function loadBuildPagesModule(projectDir: string): Promise<BuildPagesModule> {
  const manifestPath = await findProjectPackageManifest(projectDir, RENDER_REACT_PACKAGE);

  if (manifestPath === null) {
    throw new CliError(
      `pages:build: ${RENDER_REACT_PACKAGE} не установлен в проекте — ` +
        `добавьте его: npm i -D ${RENDER_REACT_PACKAGE} react react-dom`,
    );
  }

  const parsed = await readJsonFile(manifestPath);
  if (!isRecord(parsed)) {
    throw new CliError(`pages:build: package.json ${RENDER_REACT_PACKAGE} должен быть объектом`);
  }

  const entries = subpathEntries(manifestPath, parsed, './build-pages');
  const imported = await importPackageModule(entries);

  if (imported.module === null) {
    throw new CliError(
      `pages:build: не удалось загрузить ${RENDER_REACT_PACKAGE}/build-pages` +
        (imported.error === null ? '' : `: ${imported.error}`),
    );
  }

  const buildPages = imported.module.buildPages;
  if (typeof buildPages !== 'function') {
    throw new CliError(
      `pages:build: ${RENDER_REACT_PACKAGE}/build-pages не экспортирует buildPages()`,
    );
  }

  const watchPages = imported.module.watchPages;
  if (watchPages !== undefined && typeof watchPages !== 'function') {
    throw new CliError(`pages:build: ${RENDER_REACT_PACKAGE}/build-pages: watchPages — не функция`);
  }

  return {
    buildPages: buildPages as BuildPagesModule['buildPages'],
    ...(watchPages === undefined
      ? {}
      : { watchPages: watchPages as NonNullable<BuildPagesModule['watchPages']> }),
  };
}

function subpathEntries(
  manifestPath: string,
  manifest: Record<string, unknown>,
  subpath: string,
): string[] {
  const packageDir = dirname(manifestPath);
  const candidates: string[] = [];
  const exportsField = manifest.exports;

  if (isRecord(exportsField)) {
    const entry = exportsField[subpath];

    if (typeof entry === 'string') {
      candidates.push(resolve(packageDir, entry));
    } else if (isRecord(entry)) {
      for (const key of ['import', 'node', 'default']) {
        const value = entry[key];
        if (typeof value === 'string') candidates.push(resolve(packageDir, value));
      }
    }
  }

  candidates.push(join(packageDir, 'dist', 'build-pages.js'));
  candidates.push(join(packageDir, 'build-pages.js'));

  return [...new Set(candidates)];
}
