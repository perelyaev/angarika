import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stat } from 'node:fs/promises';
import type { App, Context, Middleware, RequestLike, RouteMethod } from '@angarika/core';
import { createPageHandler } from './handler.js';
import { mountMetadataRoutes } from './metadata-routes.js';
import type { CreatePageHandlerOptions, PageRoute } from './types.js';

/** Минимальная форма маршрута из `@angarika/approuter`; без импорта tools-пакета. */
export interface AppRouteLike {
  readonly kind: 'page' | 'route';
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly catchAll?: 'required' | 'optional';
}

export type AppRouteHandler = (request: RequestLike, ctx: Context) => unknown;

export interface MountAppRouterOptions {
  readonly app: App;
  /** Каталог `app/` или `src/app/`. */
  readonly root: string;
  /** Каталог собранных модулей (`.angarika/pages`). */
  readonly buildDir: string;
  /** Маршруты из `scanApp`/`scanRoutes`. */
  readonly routes: readonly AppRouteLike[];
  /** Опции page-handler: `notFound`, `renderer`, кэш, `onError` и т.п. */
  readonly pageOptions?: Omit<CreatePageHandlerOptions, 'root' | 'buildDir' | 'pages'>;
  /** Загрузчик собранного модуля; по умолчанию — динамический import. */
  readonly loadModule?: (path: string) => Promise<Record<string, unknown>>;
  /** Загружать `<root>/middleware.ts` перед маршрутами; по умолчанию true. */
  readonly middleware?: boolean;
  /** Монтировать `sitemap.ts`/`robots.ts`; по умолчанию true. */
  readonly metadataRoutes?: boolean;
}

/**
 * Runtime-интеграция R1: регистрирует `route.ts` из собранного `buildDir` и
 * монтирует страницы одним catch-all. Вызывать до `app.start()`.
 *
 * `route.ts` экспортирует HTTP-методы `(request, ctx) => Response|unknown`;
 * страницы обслуживает `createPageHandler`, поэтому API-маршруты должны быть
 * зарегистрированы раньше catch-all — функция делает это сама.
 */
export async function mountAppRouter(options: MountAppRouterOptions): Promise<void> {
  if (options.middleware !== undefined && typeof options.middleware !== 'boolean') {
    throw new TypeError('mountAppRouter: middleware должен быть boolean');
  }
  if (options.metadataRoutes !== undefined && typeof options.metadataRoutes !== 'boolean') {
    throw new TypeError('mountAppRouter: metadataRoutes должен быть boolean');
  }
  const root = resolve(options.root);
  const buildDir = resolve(options.buildDir);
  const pages: PageRoute[] = options.routes
    .filter((route) => route.kind === 'page')
    .map((route) => ({ route: route.path, file: route.file }));

  if (options.middleware !== false) {
    const middlewarePath = compiledPath(buildDir, 'middleware.ts');
    if (await isFile(middlewarePath)) {
      const module = await (options.loadModule ?? loadModule)(middlewarePath);
      if (typeof module.default !== 'function') {
        throw new TypeError('mountAppRouter: middleware.js не экспортирует default');
      }
      options.app.use(module.default as Middleware);
    }
  }

  if (options.metadataRoutes !== false) {
    const sitemapPath = compiledPath(buildDir, 'sitemap.ts');
    const robotsPath = compiledPath(buildDir, 'robots.ts');
    const sitemap = (await isFile(sitemapPath))
      ? await (options.loadModule ?? loadModule)(sitemapPath)
      : undefined;
    const robots = (await isFile(robotsPath))
      ? await (options.loadModule ?? loadModule)(robotsPath)
      : undefined;
    if (sitemap !== undefined && typeof sitemap.default !== 'function') {
      throw new TypeError('mountAppRouter: sitemap.js не экспортирует default');
    }
    if (robots !== undefined && typeof robots.default !== 'function') {
      throw new TypeError('mountAppRouter: robots.js не экспортирует default');
    }
    mountMetadataRoutes(options.app, {
      ...(sitemap === undefined ? {} : { sitemap }),
      ...(robots === undefined ? {} : { robots }),
    });
  }

  for (const route of options.routes) {
    if (route.kind !== 'route') continue;

    // @vite-ignore: путь вычисляется в рантайме (buildDir), Vite не должен
    // пытаться резолвить его на этапе тестов/сборки.
    const modulePath = compiledPath(buildDir, route.file);
    const module = await (options.loadModule ?? loadModule)(modulePath);
    const handler = module[route.method];
    if (typeof handler !== 'function') {
      throw new TypeError(
        `mountAppRouter: ${route.file} не экспортирует ${route.method} для ${route.path}`,
      );
    }

    const register = (path: string): void => {
      options.app.on(route.method as RouteMethod, path, (ctx) =>
        (handler as AppRouteHandler)(ctx.request, ctx),
      );
    };
    register(route.path);
    // [[...slug]] должен ловить и родительский путь без остатка.
    if (route.catchAll === 'optional' && route.path !== '/*' && route.path.endsWith('/*')) {
      register(route.path.slice(0, -2));
    }
  }

  if (pages.length > 0) {
    options.app.get(
      '/*',
      createPageHandler({
        root,
        buildDir,
        pages,
        ...options.pageOptions,
      }),
    );
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function loadModule(path: string): Promise<Record<string, unknown>> {
  const moduleUrl = pathToFileURL(path).href;
  return (await import(/* @vite-ignore */ moduleUrl)) as Record<string, unknown>;
}

function compiledPath(buildDir: string, file: string): string {
  const relativeFile = file.replaceAll('\\', '/').replace(/\.(?:tsx?|jsx?)$/u, '.js');
  const target = resolve(buildDir, relativeFile);
  const inside = relative(buildDir, target);
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new TypeError(`mountAppRouter: ${file} ведёт за пределы buildDir`);
  }
  return target;
}
