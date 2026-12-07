/**
 * Шаблоны `make:route`/`make:middleware`. Имя файла — kebab-case, имя
 * экспортируемой функции — PascalCase/camelCase. Всё остальное отбрасывается,
 * поэтому `make:route 'User Profile'` даёт `user-profile.ts` с валидным
 * идентификатором.
 */
export const DEFAULT_ROUTE_DIR = 'src/routes';
export const DEFAULT_MIDDLEWARE_DIR = 'src/middleware';

export const ROUTE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export type RouteMethodName = (typeof ROUTE_METHODS)[number];

export interface NameParts {
  /** kebab-case имя файла без расширения. */
  readonly file: string;
  /** camelCase для переменных. */
  readonly camel: string;
  /** PascalCase для типов/функций. */
  readonly pascal: string;
}

export function isRouteMethod(value: string): value is RouteMethodName {
  return (ROUTE_METHODS as readonly string[]).includes(value);
}

function capitalize(word: string): string {
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

/** null — имя не даёт валидного файла (например, только символы). */
export function sanitizeName(raw: string): NameParts | null {
  const file = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

  if (file === '') return null;

  const words = file.split('-').filter((word) => word !== '');
  if (words.length === 0) return null;

  const pascalRaw = words.map(capitalize).join('');
  const pascal = /^\d/u.test(pascalRaw) ? `Route${pascalRaw}` : pascalRaw;
  const camel = `${pascal.charAt(0).toLowerCase()}${pascal.slice(1)}`;

  return { file, camel, pascal };
}

export function routeTemplate(parts: NameParts, method: RouteMethodName): string {
  const handlerMethod = method.toLowerCase();
  const route = `/${parts.file}`;

  return `/**
 * ${method} ${route} — ${parts.file}.
 *
 * Подключение в приложении:
 *   import { register${parts.pascal}Route } from './routes/${parts.file}.js';
 *   register${parts.pascal}Route(app);
 */
import type { App } from '@angarika/core';

export function register${parts.pascal}Route(app: App): App {
  return app.${handlerMethod}('${route}', {
    description: '${parts.file}',
    handler: () => ({ ok: true }),
  });
}
`;
}

export function middlewareTemplate(parts: NameParts): string {
  return `/**
 * Middleware ${parts.file}.
 *
 * ctx — Context запроса, next() продолжает цепочку.
 */
import type { Middleware } from '@angarika/core';

export const ${parts.camel}Middleware: Middleware = (_ctx, next) => {
  // TODO: логика middleware до next().
  return next();
};
`;
}
