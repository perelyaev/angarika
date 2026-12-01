import { Context } from './context.js';
import { HttpError, toErrorResponse } from './errors.js';
import { runMiddleware, type Middleware } from './middleware.js';
import { Router, type Handler } from './router.js';

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

/**
 * Приложение: роуты + middleware + единый fetch(request) → Response.
 * Ничего не знает про Node, БД и auth — это подключается плагинами.
 */
export class App {
  private readonly router = new Router();
  private readonly middlewares: Middleware[] = [];

  use(...items: Middleware[]): this {
    this.middlewares.push(...items);
    return this;
  }

  on(method: RouteMethod, path: string, handler: Handler): this {
    this.router.add(method, path, handler);
    return this;
  }

  get(path: string, handler: Handler): this {
    return this.on('GET', path, handler);
  }

  post(path: string, handler: Handler): this {
    return this.on('POST', path, handler);
  }

  put(path: string, handler: Handler): this {
    return this.on('PUT', path, handler);
  }

  patch(path: string, handler: Handler): this {
    return this.on('PATCH', path, handler);
  }

  delete(path: string, handler: Handler): this {
    return this.on('DELETE', path, handler);
  }

  /** Точка входа: чистая функция, удобно тестировать и запускать где угодно. */
  async fetch(request: Request): Promise<Response> {
    const requestId = crypto.randomUUID();
    const url = new URL(request.url);
    const match = this.router.match(request.method, url.pathname);

    const ctx = new Context(request, match?.params ?? {}, requestId);
    let response: Response | undefined;

    try {
      await runMiddleware(ctx, this.middlewares, async () => {
        await ctx.parseBody();

        if (!match) {
          throw new HttpError(404, 'Маршрут не найден');
        }

        const result = await match.handler(ctx);
        response = result instanceof Response ? result : ctx.json(result ?? null);
      });
    } catch (error) {
      return withRequestId(toErrorResponse(error, requestId), requestId);
    }

    return withRequestId(response ?? new Response(null, { status: 204 }), requestId);
  }
}

export function createApp(): App {
  return new App();
}

/**
 * Добавляем requestId прямо в существующий Response.
 *
 * Раньше здесь создавался новый Response с тем же телом — это второй стрим
 * на каждый запрос и заметная просадка на бенчмарке. Заголовки у Response из
 * конструктора изменяемы, так что копия не нужна.
 */
function withRequestId(response: Response, requestId: string): Response {
  if (!response.headers.has('x-request-id')) {
    response.headers.set('x-request-id', requestId);
  }
  return response;
}
