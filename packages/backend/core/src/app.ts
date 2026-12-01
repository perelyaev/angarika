import { Context } from './context.js';
import { HttpError, toRawErrorResponse } from './errors.js';
import type { RawResponse, RequestLike } from './http.js';
import { runMiddleware, type Middleware } from './middleware.js';
import { LiteResponse } from './response.js';
import { Router, type Handler } from './router.js';

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

/**
 * Маркер «хендлер не выполнялся»: middleware мог не вызвать next().
 * Символ, а не undefined, чтобы не путать с явным `return undefined` из хендлера.
 */
const NOT_HANDLED: unique symbol = Symbol('not-handled');

/**
 * Готовый 404- объект создаётся один раз.
 *
 * `new Error()` снимает стек — на маршруте, который бьют тысячами запросов
 * в секунду, это заметная цена (бенчмарк: 12.4k → 19k+ после кэша).
 * Стеком первого создания тут можно пренебречь: это штатный ответ, а не баг.
 */
const NOT_FOUND = new HttpError(404, 'Маршрут не найден');

/**
 * Приложение: роуты + middleware + обработка запроса.
 *
 * Ничего не знает про Node, БД и auth — это подключается плагинами.
 * Два входа:
 *  - fetch(Request) → Response — переносимый контракт, работает везде;
 *  - handle(RequestLike) → RawResponse — быстрый путь для транспорта,
 *    который сам пишет ответ в сокет и не создаёт Response ради этого.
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

  /** Точка входа для Fetch API: чистая функция, удобно тестировать. */
  async fetch(request: Request): Promise<Response> {
    return toResponse(await this.handle(request));
  }

  /**
   * Быстрый путь: отдаём «сырой» ответ без Response.
   *
   * Используется Node-адаптером, чтобы не платить за конструктор Response
   * и чтение его тела на каждом запросе. Поведение то же, что у fetch —
   * разница только в том, кто собирает итоговый ответ.
   */
  async handle(request: RequestLike): Promise<RawResponse> {
    const requestId = nextRequestId();
    // Транспорт может отдать путь готовым — тогда не парсим URL ради одного pathname.
    const pathname = request.pathname ?? new URL(request.url).pathname;
    const match = this.router.match(request.method, pathname);

    const ctx = new Context(request, match?.params ?? {}, requestId);
    const method = request.method;

    try {
      let result: unknown = NOT_HANDLED;

      const execute = async (): Promise<void> => {
        // У GET/HEAD тела нет: не дёргаем parseBody и не создаём промис зря.
        if (method !== 'GET' && method !== 'HEAD') {
          await ctx.parseBody();
        }

        if (!match) {
          throw NOT_FOUND;
        }

        result = await match.handler(ctx);
      };

      // Без middleware не нужен ни dispatch, ни замыкание на каждый запрос.
      if (this.middlewares.length === 0) {
        await execute();
      } else {
        await runMiddleware(ctx, this.middlewares, execute);
      }

      // Middleware может замкнуть цепочку, не вызвав next(): тогда ответа нет,
      // и это 204, а не JSON-пустота. Явный return undefined из хендлера —
      // другое дело, он даёт JSON null.
      if (result === NOT_HANDLED) {
        return { status: 204, headers: [['x-request-id', requestId]], body: null };
      }

      return await toRawResponse(result, requestId);
    } catch (error) {
      return toRawErrorResponse(error, requestId);
    }
  }
}

export function createApp(): App {
  return new App();
}

/**
 * Результат хендлера -> «сырой» ответ.
 *
 * Для лёгких Response от ctx.json/ctx.text тело берём без всякой сборки —
 * в нём уже лежит строка. Настоящий Response (свой или вернувшийся из
 * materialize) читаем через arrayBuffer, как и раньше.
 */
async function toRawResponse(result: unknown, requestId: string): Promise<RawResponse> {
  if (result instanceof LiteResponse) {
    const raw = result.toRaw();

    if (raw !== null) {
      // В заголовках лёгкого ответа requestId уже есть — копировать не нужно.
      return raw;
    }
  }

  if (result instanceof Response) {
    const headers: [string, string][] = [];

    for (const [key, value] of result.headers) {
      headers.push([key, value]);
    }

    const body = result.body === null ? null : new Uint8Array(await result.arrayBuffer());

    return { status: result.status, headers: withRequestId(headers, requestId), body };
  }

  return {
    status: 200,
    headers: [
      ['content-type', 'application/json; charset=utf-8'],
      ['x-request-id', requestId],
    ],
    body: JSON.stringify(result ?? null),
  };
}

/**
 * requestId из счётчика, а не randomUUID на каждый запрос.
 *
 * crypto.randomUUID — это генерация 128 случайных бит и строка с дефисами,
 * заметная цена на горячем пути. Уникальности в пределах процесса хватает:
 * префикс случайный (не пересечётся между рестартами), счётчик монотонный.
 * Если понадобится криптостойкость (например, в токенах) — это другой API.
 */
const REQUEST_PREFIX = crypto.randomUUID().slice(0, 8);
let requestCounter = 0;

function nextRequestId(): string {
  requestCounter += 1;
  return `${REQUEST_PREFIX}-${String(requestCounter)}`;
}

function withRequestId(
  headers: readonly (readonly [string, string])[],
  requestId: string,
): [string, string][] {
  // Один проход и одна аллокация: раньше массив копировался дважды.
  const out: [string, string][] = [];
  let has = false;

  for (const [key, value] of headers) {
    if (key.toLowerCase() === 'x-request-id') has = true;
    out.push([key, value]);
  }

  if (!has) out.push(['x-request-id', requestId]);
  return out;
}

function toResponse(raw: RawResponse): Response {
  const headers = new Headers();

  for (const [key, value] of raw.headers) {
    headers.set(key, value);
  }

  return new Response(raw.body, {
    status: raw.status,
    ...(raw.statusText === undefined ? {} : { statusText: raw.statusText }),
    headers,
  });
}
