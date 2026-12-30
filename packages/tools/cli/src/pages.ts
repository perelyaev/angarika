import type {
  BuildPagesApi,
  PageBuildEntry,
  PageBuildManifest,
} from '@angarika/render/build-pages';
import { dirname, join, resolve } from 'node:path';
import { CliError, ExitCode } from './errors.js';
import { isRecord } from './util.js';
import { directoryExists, readJsonFile, type ProjectManifest } from './project.js';
import { findProjectPackageManifest, importPackageModule } from './packages.js';
import { scanRoutes } from './route-scan.js';
import { scanApp } from '@angarika/approuter';

export const RENDER_PACKAGE = '@angarika/render';
export const DEFAULT_PAGES_ROOT = 'app';
export const DEFAULT_PAGES_BUILD_DIR = '.angarika/pages';
export const DEFAULT_CLIENT_DIR = 'public/client';

const PAGE_FILE = /(?:^|\/)(?:page\.(?:tsx|ts|md)|[^/]+\.page\.(?:tsx|ts))$/u;

export interface PagesBuildOptions {
  /** Каталог приложения относительно проекта; по умолчанию `app`. */
  readonly root?: string;
  /** Каталог сборки относительно проекта; по умолчанию `.angarika/pages`. */
  readonly buildDir?: string;
  /**
   * Куда писать клиентский граф (`'use client'`); по умолчанию `public/client`.
   * `null` отключает сборку клиента.
   */
  readonly clientDir?: string | null;
}

export type PageBuildEntryLike = PageBuildEntry;

export type PageBuildManifestLike = PageBuildManifest;

type BuildPagesModule = BuildPagesApi;

/** `app/` остаётся legacy; при его отсутствии берём целевую конвенцию `src/app`. */
async function detectPagesRoot(projectDir: string): Promise<string> {
  if (await directoryExists(join(projectDir, DEFAULT_PAGES_ROOT))) return DEFAULT_PAGES_ROOT;
  if (await directoryExists(join(projectDir, 'src', 'app'))) return 'src/app';
  return DEFAULT_PAGES_ROOT;
}

async function scanPages(
  projectDir: string,
  root: string,
): Promise<readonly { readonly route: string; readonly file: string }[]> {
  const normalized = root.replaceAll('\\', '/').replace(/\/+$/u, '');
  if (normalized === 'src/app' || normalized.endsWith('/src/app')) {
    try {
      const scanned = await scanApp(resolve(projectDir, root));
      return scanned.routes
        .filter((route) => route.kind === 'page')
        .map((route) => ({ route: route.path, file: route.file }));
    } catch (error) {
      throw new CliError(`pages:build: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const scanned = await scanRoutes(projectDir);
  return scanned.routes
    .filter((row) => PAGE_FILE.test(row.file))
    .map((row) => ({ route: row.route, file: row.file }));
}

/** Пакет объявлен в проекте (не просто найден выше по дереву). */
export function projectDeclaresRenderPackage(manifest: Record<string, unknown>): boolean {
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const value = manifest[field];
    if (isRecord(value) && value[RENDER_PACKAGE] !== undefined) return true;
  }

  return false;
}

/**
 * Собирает страницы через `@angarika/render/build-pages`.
 *
 * CLI не зависит от React/renderer статически: модуль берётся из node_modules
 * проекта, поэтому backend-пакет остаётся без UI-рантайма.
 */
export async function buildProjectPages(
  projectDir: string,
  options: PagesBuildOptions = {},
): Promise<PageBuildManifestLike> {
  const buildPagesModule = await loadBuildPagesModule(projectDir);
  const root = options.root ?? (await detectPagesRoot(projectDir));
  const buildDir = options.buildDir ?? DEFAULT_PAGES_BUILD_DIR;
  const pages = await scanPages(projectDir, root);
  const clientDir = options.clientDir === null ? null : (options.clientDir ?? DEFAULT_CLIENT_DIR);

  let result: unknown;

  try {
    result = await buildPagesModule.buildPages({
      root: resolve(projectDir, root),
      buildDir: resolve(projectDir, buildDir),
      pages,
      ...(clientDir === null ? {} : { clientDir: resolve(projectDir, clientDir) }),
    });
  } catch (error) {
    throw new CliError(`pages:build: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!isRecord(result)) {
    throw new CliError(
      'pages:build: build-pages вернул не объект manifest — проверьте версию пакета',
      ExitCode.Error,
    );
  }

  const manifestPages = result.pages;
  if (!Array.isArray(manifestPages)) {
    throw new CliError(
      'pages:build: manifest.pages должен быть массивом — обновите @angarika/render',
      ExitCode.Error,
    );
  }

  for (const entry of manifestPages) {
    if (
      !isRecord(entry) ||
      typeof entry.source !== 'string' ||
      typeof entry.file !== 'string' ||
      typeof entry.output !== 'string' ||
      typeof entry.hash !== 'string' ||
      typeof entry.kind !== 'string'
    ) {
      throw new CliError(
        'pages:build: некорректная запись manifest.pages — обновите @angarika/render',
        ExitCode.Error,
      );
    }
  }

  if (typeof result.hash !== 'string') {
    throw new CliError(
      'pages:build: manifest.hash должен быть строкой — обновите @angarika/render',
      ExitCode.Error,
    );
  }

  return result as unknown as PageBuildManifestLike;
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
      `pages:build: ${RENDER_PACKAGE}/build-pages не экспортирует watchPages(); ` +
        'обновите пакет',
    );
  }

  const root = options.root ?? (await detectPagesRoot(projectDir));
  const buildDir = options.buildDir ?? DEFAULT_PAGES_BUILD_DIR;
  const pages = await scanPages(projectDir, root);

  await buildPagesModule.watchPages({
    root: resolve(projectDir, root),
    buildDir: resolve(projectDir, buildDir),
    pages,
    // Watch не должен стирать buildDir: там search-index.json и старые
    // артефакты, которые переживают одну пересборку.
    clean: false,
    ...(callbacks.signal === undefined ? {} : { signal: callbacks.signal }),
    onBuild: (manifest) => {
      callbacks.onBuild?.(manifest);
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
  const hasPages =
    (await directoryExists(join(project.dir, 'app'))) ||
    (await directoryExists(join(project.dir, 'src', 'app')));
  if (!hasPages) return null;

  return buildProjectPages(project.dir);
}

/**
 * Число собранных страниц: manifest содержит и layout/вспомогательные модули,
 * поэтому считаем только `page`/`markdown`.
 */
export function countBuiltPages(entries: readonly PageBuildEntryLike[]): number {
  return entries.filter((entry) => entry.kind === 'page' || entry.kind === 'markdown').length;
}

async function loadBuildPagesModule(projectDir: string): Promise<BuildPagesModule> {
  const manifestPath = await findProjectPackageManifest(projectDir, RENDER_PACKAGE);

  if (manifestPath === null) {
    throw new CliError(
      `pages:build: ${RENDER_PACKAGE} не установлен в проекте — ` +
        `добавьте его в зависимости проекта вместе с react и react-dom`,
    );
  }

  const parsed = await readJsonFile(manifestPath);
  if (!isRecord(parsed)) {
    throw new CliError(`pages:build: package.json ${RENDER_PACKAGE} должен быть объектом`);
  }

  const entries = subpathEntries(manifestPath, parsed, './build-pages');
  const imported = await importPackageModule(entries);

  if (imported.module === null) {
    throw new CliError(
      `pages:build: не удалось загрузить ${RENDER_PACKAGE}/build-pages` +
        (imported.error === null ? '' : `: ${imported.error}`),
    );
  }

  const buildPages = imported.module.buildPages;
  if (typeof buildPages !== 'function') {
    throw new CliError(`pages:build: ${RENDER_PACKAGE}/build-pages не экспортирует buildPages()`);
  }

  const watchPages = imported.module.watchPages;
  if (watchPages !== undefined && typeof watchPages !== 'function') {
    throw new CliError(`pages:build: ${RENDER_PACKAGE}/build-pages: watchPages — не функция`);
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
