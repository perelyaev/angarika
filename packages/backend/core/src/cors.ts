import type { App } from './app.js';
import type { Context } from './context.js';
import type { Middleware } from './middleware.js';

export interface CorsOptions {
  origins: string | readonly string[] | ((origin: string) => boolean);
  methods?: readonly string[];
  allowedHeaders?: readonly string[];
  exposedHeaders?: readonly string[];
  credentials?: boolean;
  maxAge?: number;
}

function allowed(origin: string, sources: CorsOptions['origins']): boolean {
  if (typeof sources === 'function') return sources(origin);
  if (typeof sources === 'string') return sources === origin || sources === '*';
  return sources.includes(origin) || sources.includes('*');
}

function apply(ctx: Context, options: CorsOptions): void {
  const origin = ctx.header('origin');

  // Vary нужен и при отказе: ответ зависит от Origin, иначе общий кэш
  // может отдать «разрешённый» вариант запросу с чужим Origin.
  ctx.setResponseHeader('vary', 'Origin');

  if (origin === null || !allowed(origin, options.origins)) return;

  const any =
    typeof options.origins === 'string'
      ? options.origins === '*'
      : Array.isArray(options.origins) && options.origins.includes('*');

  ctx.setResponseHeader(
    'access-control-allow-origin',
    any && options.credentials !== true ? '*' : origin,
  );
  if (options.credentials === true)
    ctx.setResponseHeader('access-control-allow-credentials', 'true');
  if (options.exposedHeaders !== undefined) {
    ctx.setResponseHeader('access-control-expose-headers', options.exposedHeaders.join(', '));
  }
  if (options.methods !== undefined) {
    ctx.setResponseHeader('access-control-allow-methods', options.methods.join(', '));
  }
  if (options.allowedHeaders !== undefined) {
    ctx.setResponseHeader('access-control-allow-headers', options.allowedHeaders.join(', '));
  }
  if (options.maxAge !== undefined) {
    ctx.setResponseHeader('access-control-max-age', String(options.maxAge));
  }
}

/** Middleware для обычных ответов; preflight обрабатывает installCors(). */
export function cors(options: CorsOptions): Middleware {
  return async (ctx, next) => {
    apply(ctx, options);
    await next();
  };
}

/** Регистрирует OPTIONS-обработчик до роутов и подключает middleware. */
export function installCors(app: App, options: CorsOptions): App {
  app.on('OPTIONS', '/*', (ctx) => {
    apply(ctx, options);
    return new Response(null, { status: 204 });
  });
  app.use(cors(options));
  return app;
}
