import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export type RouteSource = 'convention' | 'override' | 'legacy';
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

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

const PAGE_FILES = new Set(['page.tsx', 'page.ts']);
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
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.isFile()) files.push(path);
  }

  return files;
}

/** Убирает комментарии и содержимое строк, сохраняя переводы строк. */
function stripCommentsAndStrings(source: string): string {
  let result = '';
  let index = 0;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (state === 'code') {
      if (char === '/' && next === '/') {
        state = 'line';
        result += '  ';
        index += 2;
      } else if (char === '/' && next === '*') {
        state = 'block';
        result += '  ';
        index += 2;
      } else if (char === "'") {
        state = 'single';
        result += ' ';
        index += 1;
      } else if (char === '"') {
        state = 'double';
        result += ' ';
        index += 1;
      } else if (char === '`') {
        state = 'template';
        result += ' ';
        index += 1;
      } else {
        result += char;
        index += 1;
      }
      continue;
    }

    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
        result += '\n';
      } else {
        result += ' ';
      }
      index += 1;
      continue;
    }

    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        result += '  ';
        index += 2;
      } else {
        result += char === '\n' ? '\n' : ' ';
        index += 1;
      }
      continue;
    }

    // Внутри строки: экранирование и закрывающая кавычка.
    if (char === '\\') {
      result += '  ';
      index += 2;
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
    index += 1;
  }

  return result;
}

export function exportedNames(source: string): Set<string> {
  const clean = stripCommentsAndStrings(source);
  const names = new Set<string>();

  const declaration =
    /\bexport\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of clean.matchAll(declaration)) {
    if (match[1] !== undefined) names.add(match[1]);
  }

  const list = /\bexport\s*\{([^}]*)\}/g;
  for (const match of clean.matchAll(list)) {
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

function stringExport(source: string, name: string): string | undefined {
  const pattern = new RegExp(`\\bexport\\s+(?:const|let|var)\\s+${name}\\s*=\\s*(['"])([^'"]*)\\1`);
  return pattern.exec(source)?.[2];
}

function arrayExport(source: string, name: string): string[] | undefined {
  const pattern = new RegExp(`\\bexport\\s+(?:const|let|var)\\s+${name}\\s*=\\s*\\[([^\\]]*)\\]`);
  const body = pattern.exec(source)?.[1];
  if (body === undefined) return undefined;

  return [...body.matchAll(/(['"])([^'"]*)\1/g)]
    .map((match) => match[2])
    .filter((value): value is string => value !== undefined);
}

function routeValue(source: string): { method: HttpMethod; path: string } | undefined {
  const literal = stringExport(source, 'route');
  if (literal !== undefined) {
    const match = /^(GET|POST|PATCH|DELETE|PUT|HEAD|OPTIONS)\s+(\/\S*)$/.exec(literal.trim());
    if (match) {
      const method =
        match[1] === 'PUT'
          ? 'PATCH'
          : match[1] === 'HEAD' || match[1] === 'OPTIONS'
            ? 'GET'
            : match[1];
      return { method: method as HttpMethod, path: match[2] ?? '/' };
    }
    return { method: 'GET', path: literal.startsWith('/') ? literal : `/${literal}` };
  }

  const object = /\bexport\s+(?:const|let|var)\s+route\s*=\s*\{([\s\S]*?)\}/.exec(source)?.[1];
  if (object === undefined) return undefined;
  const method = /method\s*:\s*(['"])(GET|POST|PATCH|DELETE|PUT|HEAD|OPTIONS)\1/.exec(object)?.[2];
  const path = /path\s*:\s*(['"])([^'"]*)\1/.exec(object)?.[2];
  if (path === undefined) return undefined;

  return { method: (method === 'PUT' ? 'PATCH' : (method ?? 'GET')) as HttpMethod, path };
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
  const parts = route
    .split('/')
    .filter((part) => part !== '')
    .map((part) => {
      if (part === '*') return 'Path';
      if (part.startsWith(':')) return `By${capitalize(part.slice(1))}`;
      if (part.startsWith('*')) return `By${capitalize(part.slice(1))}Path`;
      return capitalize(part.replace(/[^A-Za-z0-9]+/g, ' '));
    });
  const suffix = parts.join('');
  return `${method.toLowerCase()}${suffix === '' ? 'Root' : suffix}`;
}

function capitalize(value: string): string {
  if (value === '') return '';
  return value.charAt(0).toUpperCase() + value.slice(1);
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
    const flatSegments = [...segments.slice(0, -1), withoutExt];
    if (withoutExt.includes(']') || withoutExt.includes('[')) {
      return { route: deriveRoute(flatSegments), source: 'legacy', segments: flatSegments };
    }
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
  const exports = [...exportedNames(source)].sort();
  const override = allowOverride ? routeValue(source) : undefined;

  const route = override?.path ?? fallbackRoute;
  const routeMethod = override?.method ?? method;
  const sourceType: RouteSource = override === undefined ? fallbackSource : 'override';
  const cache = stringExport(source, 'cache');
  const tags = arrayExport(source, 'tags');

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
      rows.push(await scanFile(sibling, info.route, 'convention', method, false, projectRoot));
    }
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

  rows.sort((a, b) => a.route.localeCompare(b.route) || a.method.localeCompare(b.method));

  return { routes: rows, files };
}

/** Проверка для build: конфликт обязан валить сборку до запуска tsc. */
export async function assertNoRouteConflicts(projectRoot: string): Promise<void> {
  await scanRoutes(projectRoot);
}
