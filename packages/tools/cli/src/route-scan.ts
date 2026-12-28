import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { operationIdOf } from '@angarika/core';

export type RouteSource = 'convention' | 'override' | 'legacy';

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export interface ScannedRoute {
  readonly file: string;
  readonly method: HttpMethod;
  readonly route: string;
  readonly source: RouteSource;
  readonly operationId: string;
  readonly cache?: string;
  readonly tags?: readonly string[];
  readonly exports: readonly string[];
}

export interface ScanResult {
  readonly routes: readonly ScannedRoute[];
  readonly files: readonly string[];
}

/** Конфликт «путь + метод»; оба файла и SOURCE попадают в сообщение. */
export class RouteConflictError extends Error {
  readonly conflicts: readonly {
    readonly method: string;
    readonly route: string;
    readonly first: ScannedRoute;
    readonly second: ScannedRoute;
  }[];

  constructor(conflicts: RouteConflictError['conflicts']) {
    const lines = conflicts.map(
      (conflict) =>
        `  ${conflict.method} ${conflict.route}: ` +
        `${conflict.first.file} (${conflict.first.source}) ↔ ` +
        `${conflict.second.file} (${conflict.second.source})`,
    );

    super(`конфликт маршрутов (путь + метод):\n${lines.join('\n')}`);
    this.name = 'RouteConflictError';
    this.conflicts = conflicts;
  }
}

const PAGE_FILES = new Set(['page.tsx', 'page.ts', 'page.md']);
const MUTATION_METHODS: Readonly<Record<string, HttpMethod>> = {
  create: 'POST',
  update: 'PATCH',
  remove: 'DELETE',
};

const MUTATION_FILES = new Set(Object.keys(MUTATION_METHODS).map((name) => `${name}.ts`));

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function walk(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }

  const files: string[] = [];
  for (const entry of entries.sort((a, b) => compareCodeUnits(a.name, b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
  }

  return files;
}

interface MaskedSource {
  readonly code: string;
  readonly strings: readonly string[];
}

/**
 * Маскирует комментарии и строковые литералы. Строки заменяются
 * плейсхолдерами, значения сохраняются отдельно: парсер видит только код,
 * но может достать литерал route/cache/tags, не исполняя файл.
 */
function maskSource(source: string): MaskedSource {
  let code = '';
  const strings: string[] = [];
  let index = 0;

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        code += ' ';
        index += 1;
      }
      continue;
    }

    if (char === '/' && next === '*') {
      code += '  ';
      index += 2;
      while (index < source.length) {
        if (source[index] === '*' && source[index + 1] === '/') {
          code += '  ';
          index += 2;
          break;
        }
        code += source[index] === '\n' ? '\n' : ' ';
        index += 1;
      }
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      let value = '';
      index += 1;
      while (index < source.length) {
        const current = source[index] ?? '';
        if (current === '\\') {
          value += current + (source[index + 1] ?? '');
          index += 2;
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        value += current;
        index += 1;
      }
      const placeholder = `__ANG_STR_${String(strings.length)}__`;
      strings.push(value);
      code += `"${placeholder}"`;
      continue;
    }

    code += char;
    index += 1;
  }

  return { code, strings };
}

function resolveString(value: string, strings: readonly string[]): string {
  const match = /^__ANG_STR_(\d+)__$/.exec(value);
  if (match?.[1] === undefined) return value;
  return strings[Number(match[1])] ?? '';
}

function exportedNamesFromCode(code: string): Set<string> {
  const names = new Set<string>();

  const declaration =
    /\bexport\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of code.matchAll(declaration)) {
    if (match[1] !== undefined) names.add(match[1]);
  }

  const list = /\bexport\s*\{([^}]*)\}/g;
  for (const match of code.matchAll(list)) {
    for (const part of (match[1] ?? '').split(',')) {
      const trimmed = part.trim();
      if (trimmed === '') continue;
      const alias = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(trimmed);
      if (alias?.[1] !== undefined) names.add(alias[1]);
      else if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) names.add(trimmed);
    }
  }

  return names;
}

export function exportedNames(source: string): Set<string> {
  return exportedNamesFromCode(maskSource(source).code);
}

function stringExport(masked: MaskedSource, name: string): string | undefined {
  const pattern = new RegExp(`\\bexport\\s+(?:const|let|var)\\s+${name}\\s*=\\s*(['"])([^'"]*)\\1`);
  const value = pattern.exec(masked.code)?.[2];
  return value === undefined ? undefined : resolveString(value, masked.strings);
}

function arrayExport(masked: MaskedSource, name: string): string[] | undefined {
  const pattern = new RegExp(`\\bexport\\s+(?:const|let|var)\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`);
  const body = pattern.exec(masked.code)?.[1];
  if (body === undefined) return undefined;

  return [...body.matchAll(/(['"])([^'"]*)\1/g)]
    .map((match) => resolveString(match[2] ?? '', masked.strings))
    .filter((value) => value !== '');
}

function routeValue(masked: MaskedSource): { method: HttpMethod; path: string } | undefined {
  const literal = stringExport(masked, 'route');
  if (literal !== undefined) {
    const match = /^(GET|POST|PATCH|DELETE|PUT|HEAD|OPTIONS)\s+(\/\S*)$/.exec(literal.trim());
    if (match) {
      return { method: match[1] as HttpMethod, path: match[2] ?? '/' };
    }
    return { method: 'GET', path: literal.startsWith('/') ? literal : `/${literal}` };
  }

  const object = /\bexport\s+(?:const|let|var)\s+route\s*=\s*\{([\s\S]*?)\}/.exec(masked.code)?.[1];
  if (object === undefined) return undefined;
  const methodRaw = /method\s*:\s*(['"])([^'"]*)\1/.exec(object)?.[2];
  const pathRaw = /path\s*:\s*(['"])([^'"]*)\1/.exec(object)?.[2];
  if (pathRaw === undefined) return undefined;

  const methods: readonly HttpMethod[] = [
    'GET',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    'HEAD',
    'OPTIONS',
  ];
  const methodValue = resolveString(methodRaw ?? '', masked.strings).toUpperCase();
  const method = methods.includes(methodValue as HttpMethod) ? (methodValue as HttpMethod) : 'GET';
  const path = resolveString(pathRaw, masked.strings);
  return { method, path };
}

function toSegments(relativePath: string): string[] {
  return relativePath.split(sep).filter((segment) => segment !== '');
}

function toRouteSegment(segment: string): string {
  if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return `*${segment.slice(5, -2)}`;
  if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return `*${segment.slice(4, -1)}`;
  if (/^\[[^\]]+\]$/.test(segment)) return `:${segment.slice(1, -1)}`;
  return segment;
}

function deriveRoute(segments: readonly string[]): string {
  if (segments.length === 0) return '/';
  return `/${segments.map((segment) => toRouteSegment(segment)).join('/')}`;
}

/** operationId зависит только от метода и пути, не от имени файла/папки. */
export function operationIdFor(method: string, route: string): string {
  return operationIdOf(method, route);
}

function pageFileInfo(
  file: string,
  appDir: string,
): {
  route: string;
  source: RouteSource;
  segments: string[];
} | null {
  const relativePath = relative(appDir, file);
  const segments = toSegments(relativePath);
  const basename = segments[segments.length - 1];

  if (basename === undefined) return null;
  if (PAGE_FILES.has(basename)) {
    return {
      route: deriveRoute(segments.slice(0, -1)),
      source: 'convention',
      segments: segments.slice(0, -1),
    };
  }

  // Плоский legacy-файл: app/products/[id].page.tsx.
  if (basename.endsWith('.page.tsx') || basename.endsWith('.page.ts')) {
    const withoutExt = basename.replace(/\.page\.(tsx|ts)$/, '');
    const flatSegments =
      withoutExt === 'index' ? segments.slice(0, -1) : [...segments.slice(0, -1), withoutExt];
    return { route: deriveRoute(flatSegments), source: 'legacy', segments: flatSegments };
  }

  return null;
}

async function scanFile(
  file: string,
  fallbackRoute: string,
  fallbackSource: RouteSource,
  method: HttpMethod,
  allowOverride: boolean,
  projectRoot: string,
): Promise<ScannedRoute> {
  const source = await readFile(file, 'utf8');

  // Markdown-страница: контент, а не код. Экспортов/override/cache/tags нет,
  // маршрут задаёт только каталог.
  if (file.endsWith('.md')) {
    return {
      file: relative(projectRoot, file).replaceAll(sep, '/'),
      method,
      route: fallbackRoute,
      source: fallbackSource,
      operationId: operationIdFor(method, fallbackRoute),
      exports: [],
    };
  }

  const masked = maskSource(source);
  const exports = [...exportedNamesFromCode(masked.code)].sort();
  const override = allowOverride ? routeValue(masked) : undefined;

  const route = override?.path ?? fallbackRoute;
  const routeMethod = override?.method ?? method;
  const sourceType: RouteSource = override === undefined ? fallbackSource : 'override';
  const cache = stringExport(masked, 'cache');
  const tags = arrayExport(masked, 'tags');

  return {
    file: relative(projectRoot, file).replaceAll(sep, '/'),
    method: routeMethod,
    route,
    source: sourceType,
    operationId: operationIdFor(routeMethod, route),
    ...(cache === undefined ? {} : { cache }),
    ...(tags === undefined ? {} : { tags }),
    exports,
  };
}

/**
 * Сканирует `app/` без импорта/исполнения пользовательского кода.
 * Возвращает страницы, мутации и конфликты; файлы только читаются.
 */
export async function scanRoutes(projectRoot: string): Promise<ScanResult> {
  const appDir = join(projectRoot, 'app');
  const files = (await walk(appDir)).sort();
  const pageFiles = files.filter((file) => {
    const basename = file.slice(file.lastIndexOf(sep) + 1);
    return (
      PAGE_FILES.has(basename) || basename.endsWith('.page.tsx') || basename.endsWith('.page.ts')
    );
  });
  const rows: ScannedRoute[] = [];

  for (const file of pageFiles) {
    const info = pageFileInfo(file, appDir);
    if (info === null) continue;

    const page = await scanFile(file, info.route, info.source, 'GET', true, projectRoot);
    rows.push(page);

    const directory = file.slice(0, file.lastIndexOf(sep));
    for (const mutation of MUTATION_FILES) {
      const sibling = join(directory, mutation);
      if (!files.includes(sibling)) continue;
      const method = MUTATION_METHODS[mutation.replace('.ts', '')];
      if (method === undefined) continue;
      // route-экспорт страницы задаёт путь и колоцированным мутациям.
      rows.push(await scanFile(sibling, page.route, 'convention', method, false, projectRoot));
    }
  }

  // API-only мутации без page.tsx: app/webhooks/create.ts → POST /webhooks.
  const mutationWithoutPage = files.filter((file) => {
    const basename = file.slice(file.lastIndexOf(sep) + 1);
    if (!MUTATION_FILES.has(basename)) return false;
    const directory = file.slice(0, file.lastIndexOf(sep));
    return (
      !files.includes(join(directory, 'page.tsx')) &&
      !files.includes(join(directory, 'page.ts')) &&
      !files.includes(join(directory, 'page.md'))
    );
  });

  for (const file of mutationWithoutPage) {
    const basename = file.slice(file.lastIndexOf(sep) + 1);
    const method = MUTATION_METHODS[basename.replace('.ts', '')];
    if (method === undefined) continue;
    const directory = file.slice(0, file.lastIndexOf(sep));
    const relativeDirectory = relative(appDir, directory);
    const route = deriveRoute(toSegments(relativeDirectory));
    rows.push(await scanFile(file, route, 'convention', method, false, projectRoot));
  }

  const conflicts: {
    method: string;
    route: string;
    first: ScannedRoute;
    second: ScannedRoute;
  }[] = [];
  const seen = new Map<string, ScannedRoute>();
  for (const row of rows) {
    const key = `${row.method} ${row.route}`;
    const existing = seen.get(key);
    if (existing === undefined) seen.set(key, row);
    else conflicts.push({ method: row.method, route: row.route, first: existing, second: row });
  }

  if (conflicts.length > 0) throw new RouteConflictError(conflicts);

  rows.sort((a, b) => compareCodeUnits(a.route, b.route) || compareCodeUnits(a.method, b.method));

  return { routes: rows, files };
}

/** Проверка для build: конфликт обязан валить сборку до запуска tsc. */
export async function assertNoRouteConflicts(projectRoot: string): Promise<void> {
  await scanRoutes(projectRoot);
}
