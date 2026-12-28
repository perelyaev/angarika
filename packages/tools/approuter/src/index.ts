import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operationIdOf } from '@angarika/core';

export type AppRouteKind = 'page' | 'route';

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
export type AppRouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface AppRoute {
  readonly kind: AppRouteKind;
  readonly method: AppRouteMethod;
  readonly path: string;
  /** Файл относительно `src/app`. */
  readonly file: string;
  /** Layout-файлы от корня к каталогу страницы; у route.ts пусто (ADR §9). */
  readonly layouts: readonly string[];
  /** У wildcard (`*`) не задаётся: operationId коллидирует с точным роутом. */
  readonly operationId?: string;
  /** `[[...slug]]` — optional catch-all; `[...slug]` — required. */
  readonly catchAll?: 'required' | 'optional';
}

export interface AppScanResult {
  readonly routes: readonly AppRoute[];
  readonly layouts: readonly string[];
}

export type AppRouterIssueCode =
  | 'missing_default_export'
  | 'missing_route_method'
  | 'page_route_conflict'
  | 'duplicate_route'
  | 'dynamic_segment_conflict'
  | 'catch_all_not_last'
  | 'unsupported_segment'
  | 'unsupported_mode'
  | 'duplicate_layout'
  | 'app_root_not_found';

export interface AppRouterIssue {
  readonly code: AppRouterIssueCode;
  readonly message: string;
  readonly file?: string;
  readonly path?: string;
}

export class AppRouterScanError extends Error {
  readonly issues: readonly AppRouterIssue[];

  constructor(issues: readonly AppRouterIssue[]) {
    super(
      `app-router: ${String(issues.length)} ошибок конвенции:\n` +
        issues.map((issue) => `  - ${issue.message}`).join('\n'),
    );
    this.name = 'AppRouterScanError';
    this.issues = issues;
  }
}

const PAGE_FILES = new Set(['page.tsx', 'page.ts']);
const LAYOUT_FILES = new Set(['layout.tsx', 'layout.ts']);
const ROUTE_FILES = new Set(['route.ts']);
const HTTP_METHODS = new Set<AppRouteMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

interface ScannedFile {
  readonly abs: string;
  readonly rel: string;
  readonly directory: string;
  readonly name: string;
}

/**
 * Сканирует `src/app` по Next-подобной конвенции и возвращает IR.
 *
 * Не исполняет код: экспорты читаются из маскированного исходника.
 * Ошибки конвенции собираются в `AppRouterScanError`, а не теряются.
 */
export async function scanApp(appRoot: string): Promise<AppScanResult> {
  const files = await walk(appRoot);
  const issues: AppRouterIssue[] = [];
  const layoutByDir = new Map<string, string>();
  const layouts: string[] = [];

  for (const file of files) {
    if (!LAYOUT_FILES.has(file.name)) continue;
    const previous = layoutByDir.get(file.directory);
    if (previous !== undefined) {
      issues.push(
        issue('duplicate_layout', file.rel, `второй layout в каталоге; уже есть ${previous}`),
      );
    }
    layouts.push(file.rel);
    layoutByDir.set(file.directory, file.rel);
    const rawLayout = await readSource(file.abs);
    const maskedLayout = maskSource(rawLayout);
    if (!hasDefaultExport(maskedLayout)) {
      issues.push(issue('missing_default_export', file.rel, 'layout должен иметь default export'));
    }
    checkMode(exportedNames(maskedLayout), rawLayout, file.rel, issues);
  }

  const routes: AppRoute[] = [];
  const seen = new Map<string, { file: string; kind: AppRouteKind }>();
  const dynamicByParent = new Map<string, string>();
  const pageDirs = new Map<string, string>();
  const routeDirs = new Map<string, string>();
  const reportedConflictDirs = new Set<string>();

  for (const file of files) {
    const isPage = PAGE_FILES.has(file.name);
    const isRoute = ROUTE_FILES.has(file.name);
    if (!isPage && !isRoute) continue;

    const rawSource = await readSource(file.abs);
    const source = maskSource(rawSource);
    const names = exportedNames(source);
    const directory = file.directory;
    const path = routePath(directory, file.rel);
    const catchAll = path.includes('*')
      ? /\[\[\.{3}[^\]]+\]\]/u.test(directory)
        ? ('optional' as const)
        : ('required' as const)
      : undefined;
    const layoutsForPage = isPage ? layoutChain(directory) : [];

    if (isPage) {
      pageDirs.set(directory, file.rel);
      if (!hasDefaultExport(source)) {
        issues.push(issue('missing_default_export', file.rel, 'page должен иметь default export'));
      }
      checkMode(names, rawSource, file.rel, issues);
      addRoute({
        kind: 'page',
        method: 'GET',
        path,
        file: file.rel,
        layouts: layoutsForPage,
        directory,
        ...(catchAll === undefined ? {} : { catchAll }),
      });
    } else {
      routeDirs.set(directory, file.rel);
      const methods = [...names].filter((name): name is AppRouteMethod => isHttpMethod(name));
      if (methods.length === 0) {
        issues.push(
          issue('missing_route_method', file.rel, 'route.ts должен экспортировать HTTP-метод'),
        );
      }
      checkMode(names, rawSource, file.rel, issues);
      for (const method of methods) {
        addRoute({
          kind: 'route',
          method,
          path,
          file: file.rel,
          layouts: [],
          directory,
          ...(catchAll === undefined ? {} : { catchAll }),
        });
      }
    }
  }

  for (const [directory, pageFile] of pageDirs) {
    const routeFile = routeDirs.get(directory);
    if (routeFile === undefined) continue;
    if (!reportedConflictDirs.has(directory)) {
      reportedConflictDirs.add(directory);
      issues.push(
        issue('page_route_conflict', pageFile, `page и route в одном каталоге (${routeFile})`),
      );
    }
  }

  if (issues.length > 0) throw new AppRouterScanError(issues);

  routes.sort((left, right) =>
    left.path === right.path
      ? compareCodeUnits(left.method, right.method)
      : compareCodeUnits(left.path, right.path),
  );
  layouts.sort(compareCodeUnits);

  return { routes, layouts };

  function addRoute(route: Omit<AppRoute, 'operationId'> & { directory: string }): void {
    const key = `${route.method} ${route.path}`;
    const previous = seen.get(key);
    if (previous !== undefined) {
      if (previous.kind === route.kind) {
        issues.push(
          issue(
            'duplicate_route',
            route.file,
            `${key} уже объявлен в ${previous.file}`,
            route.path,
          ),
        );
      } else {
        issues.push(
          issue('page_route_conflict', route.file, `page и route делят ${route.path}`, route.path),
        );
        reportedConflictDirs.add(route.directory);
      }
      return;
    }
    seen.set(key, { file: route.file, kind: route.kind });
    const { directory: _directory, ...routeData } = route;
    routes.push({
      ...routeData,
      ...(route.path.includes('*') ? {} : { operationId: operationIdOf(route.method, route.path) }),
    });
  }

  function routePath(directory: string, file: string): string {
    if (directory === '') return '/';
    const segments = directory
      .split('/')
      .filter((segment) => segment !== '')
      .filter((segment) => !(segment.startsWith('(') && segment.endsWith(')')));
    const parts: string[] = [];
    let dynamicParent = '';
    for (const [index, segment] of segments.entries()) {
      const dynamic = /^\[\[?\.{3}([A-Za-z_$][\w$]*)\]\]?$/u.exec(segment);
      if (dynamic !== null) {
        if (index !== segments.length - 1) {
          issues.push(
            issue(
              'catch_all_not_last',
              file,
              `catch-all [${dynamic[1] ?? ''}] должен быть последним сегментом`,
            ),
          );
        }
        parts.push('*');
        continue;
      }
      const param = /^\[([A-Za-z_$][\w$]*)\]$/u.exec(segment);
      if (param !== null) {
        const name = param[1] ?? 'param';
        const key = `${dynamicParent}/${String(parts.length)}`;
        const existing = dynamicByParent.get(key);
        if (existing !== undefined && existing !== name) {
          issues.push(
            issue(
              'dynamic_segment_conflict',
              file,
              `на одном уровне разные параметры: :${existing} и :${name}`,
            ),
          );
        }
        dynamicByParent.set(key, name);
        parts.push(`:${name}`);
      } else {
        if (/[:*]/u.test(segment)) {
          issues.push(
            issue(
              'unsupported_segment',
              file,
              `статический сегмент ${JSON.stringify(segment)} не может содержать : или *`,
            ),
          );
        }
        parts.push(segment);
      }
      dynamicParent = `${dynamicParent}/${segment}`;
    }
    return `/${parts.join('/')}`;
  }

  function layoutChain(directory: string): string[] {
    const chain: string[] = [];
    const root = layoutByDir.get('');
    if (root !== undefined) chain.push(root);
    const parts = directory === '' ? [] : directory.split('/');
    let current = '';
    for (const part of parts) {
      current = current === '' ? part : `${current}/${part}`;
      const layout = layoutByDir.get(current);
      if (layout !== undefined) chain.push(layout);
    }
    return chain;
  }
}

function issue(
  code: AppRouterIssueCode,
  file: string,
  message: string,
  path?: string,
): AppRouterIssue {
  return { code, file, message: `${file}: ${message}`, ...(path === undefined ? {} : { path }) };
}

async function walk(root: string, directory = ''): Promise<ScannedFile[]> {
  let entries;
  try {
    entries = await readdir(join(root, directory), { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) {
      if (directory === '') {
        throw new AppRouterScanError([
          { code: 'app_root_not_found', message: `app-router: каталог не найден: ${root}` },
        ]);
      }
      return [];
    }
    throw error;
  }

  const files: ScannedFile[] = [];
  for (const entry of entries.sort((left, right) => compareCodeUnits(left.name, right.name))) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const rel = directory === '' ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await walk(root, rel)));
    else if (
      entry.isFile() &&
      (PAGE_FILES.has(entry.name) || LAYOUT_FILES.has(entry.name) || ROUTE_FILES.has(entry.name))
    ) {
      files.push({ abs: join(root, rel), rel, directory, name: entry.name });
    }
  }
  return files;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: unknown }).code === 'ENOENT' ||
      (error as { code?: unknown }).code === 'ENOTDIR')
  );
}

async function readSource(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

function hasDefaultExport(source: string): boolean {
  return /\bexport\s+default\b/u.test(source) || /\bas\s+default\b/u.test(source);
}

function checkMode(
  names: ReadonlySet<string>,
  source: string,
  file: string,
  issues: AppRouterIssue[],
): void {
  if (!names.has('mode')) return;
  const stripped = stripComments(source);
  const declaration =
    /^\s*(?:export\s+)?(?:const|let|var)\s+mode\b([\s\S]*?);/mu.exec(stripped) ??
    /^\s*(?:export\s+)?(?:const|let|var)\s+mode\b([^\n]*)$/mu.exec(stripped);
  if (declaration === null) {
    issues.push(issue('unsupported_mode', file, 'mode должен быть объявлен строковым литералом'));
    return;
  }
  const literal = /=\s*(['"])([^'"]*)\1\s*;?/u.exec(declaration[1] ?? '');
  if (literal === null) {
    issues.push(issue('unsupported_mode', file, 'mode должен быть строковым литералом'));
    return;
  }
  if (literal[2] !== 'static') {
    issues.push(
      issue(
        'unsupported_mode',
        file,
        `режим «${literal[2] ?? ''}» не поддерживается: только static`,
      ),
    );
  }
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, (match) => match.replace(/[^\n]/gu, ' '));
}

function exportedNames(source: string): Set<string> {
  const names = new Set<string>();
  for (const match of source.matchAll(
    /\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  for (const match of source.matchAll(/\bexport\s*\{([^}]*)\}/gu)) {
    for (const item of (match[1] ?? '').split(',')) {
      const parts = item.trim().split(/\s+as\s+/u);
      const name = parts[parts.length - 1]?.trim();
      if (name !== undefined && name !== '') names.add(name);
    }
  }
  return names;
}

function isHttpMethod(name: string): name is AppRouteMethod {
  return HTTP_METHODS.has(name as AppRouteMethod);
}

/**
 * Заменяет комментарии и строки пробелами, сохраняя длину и переводы строк:
 * regex-проверки экспортов не должны срабатывать внутри строк/комментариев.
 */
function maskSource(source: string): string {
  let result = '';
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
        result += char;
      } else result += ' ';
      continue;
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        result += '  ';
        index += 1;
        state = 'code';
      } else result += char === '\n' ? '\n' : ' ';
      continue;
    }
    if (state === 'single' || state === 'double' || state === 'template') {
      if ((state === 'single' || state === 'double') && char === '\n') {
        state = 'code';
        result += char;
        continue;
      }
      if (char === '\\') {
        result += '  ';
        index += 1;
        continue;
      }
      if (
        (state === 'single' && char === "'") ||
        (state === 'double' && char === '"') ||
        (state === 'template' && char === '`')
      ) {
        state = 'code';
      }
      result += char === '\n' ? '\n' : ' ';
      continue;
    }

    if (char === '/' && next === '/') {
      result += '  ';
      index += 1;
      state = 'line';
    } else if (char === '/' && next === '*') {
      result += '  ';
      index += 1;
      state = 'block';
    } else if (char === "'") {
      result += ' ';
      state = 'single';
    } else if (char === '"') {
      result += ' ';
      state = 'double';
    } else if (char === '`') {
      result += ' ';
      state = 'template';
    } else {
      result += char;
    }
  }

  return result;
}
