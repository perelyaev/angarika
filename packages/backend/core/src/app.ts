import { Context } from './context.js';
import { HttpError, toRawErrorResponse } from './errors.js';
import type { RawBody, RawResponse, RequestLike } from './http.js';
import { runMiddleware, type Middleware } from './middleware.js';
import { LiteResponse } from './response.js';
import { Router, type Handler } from './router.js';
import type { SocketHandler, UpgradeDecision } from './ws.js';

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
 *
 * Object.freeze обязателен: это общий объект на все запросы. Если middleware
 * поймает его и допишет `details`, состояние испортится для всех следующих
 * 404. Заморозка превращает такую мутацию в ошибку сразу, а не через неделю.
 */
const NOT_FOUND: HttpError = Object.freeze(new HttpError(404, 'Маршрут не найден'));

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

  on(method: 'WS', path: string, handler: SocketHandler): this;
  on(method: RouteMethod, path: string, handler: Handler): this;
  on(method: RouteMethod | 'WS', path: string, handler: Handler | SocketHandler): this {
    this.router.add(method, path, handler as unknown as Handler);
    return this;
  }

  /** WebSocket-роут — сахар над on('WS', ...), но именно он задаёт DX. */
  ws(path: string, handler: SocketHandler): this {
    return this.on('WS', path, handler);
  }

  /** Есть ли WS-роуты: транспорт использует это для диагностики при старте. */
  hasWebSocketRoutes(): boolean {
    return this.router.hasWebSocketRoutes();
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
   * Апгрейд WebSocket: тот же middleware-пайплайн, что и у обычных запросов.
   *
   * Auth на сокете работает бесплатно: middleware на /chat бросает 401 —
   * апгрейд отклоняется обычным HTTP-ответом, сокет не создаётся.
   * WS-хендлер здесь не вызывается — его вызовет транспорт после 101.
   */
  async upgrade(request: RequestLike): Promise<UpgradeDecision> {
    const requestId = nextRequestId();
    const url = new URL(request.url);
    const pathname = request.pathname ?? url.pathname;
    const match = this.router.match('WS', pathname);
    const ctx = new Context(request, match?.params ?? {}, requestId);

    try {
      if (!match) {
        throw NOT_FOUND;
      }

      const result = await runMiddleware(ctx, this.middlewares, () => Promise.resolve());

      if (!result.reached) {
        // Middleware замкнул цепочку, не пустив апгрейд: отвечаем обычным HTTP.
        return {
          type: 'reject',
          response: {
            status: 403,
            headers: [
              ['content-type', 'application/json; charset=utf-8'],
              ['x-request-id', requestId],
            ],
            body: JSON.stringify({
              ok: false,
              error: 'Апгрейд отклонён',
              code: 'forbidden',
              requestId,
            }),
          },
        };
      }

      const options = ctx.webSocketOptions;
      const subprotocol = options?.subprotocol;

      if (subprotocol !== undefined && !offeredSubprotocols(request).includes(subprotocol)) {
        // Клиент не предлагал этот subprotocol — договариваться не о чем.
        return {
          type: 'reject',
          response: {
            status: 400,
            headers: [
              ['content-type', 'application/json; charset=utf-8'],
              ['x-request-id', requestId],
            ],
            body: JSON.stringify({
              ok: false,
              error: 'Клиент не предлагал этот subprotocol',
              code: 'invalid_subprotocol',
              requestId,
            }),
          },
        };
      }

      const handshakeHeaders = filterHandshakeHeaders(options?.headers);

      return {
        type: 'accept',
        handler: match.handler as unknown as SocketHandler,
        handshake: {
          params: match.params,
          query: url.searchParams,
          headers: request.headers,
        },
        ...(subprotocol === undefined ? {} : { subprotocol }),
        ...(handshakeHeaders.length === 0 ? {} : { headers: handshakeHeaders }),
      };
    } catch (error) {
      return { type: 'reject', response: toRawErrorResponse(error, requestId) };
    }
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

      return toRawResponse(result, requestId);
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
 * в нём уже лежит строка. Настоящий Response с телом отдаём потоком: читать
 * его в память целиком нельзя — хендлер мог вернуть прокси или файл.
 */
function toRawResponse(result: unknown, requestId: string): RawResponse {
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

    const outHeaders = withRequestId(headers, requestId);

    if (result.body === null) {
      return { status: result.status, headers: outHeaders, body: null };
    }

    return { status: result.status, headers: outHeaders, body: readStream(result.body) };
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
 * ReadableStream -> AsyncIterable без буферизации.
 *
 * Symbol.asyncIterator у ReadableStream есть не во всех средах, поэтому
 * используем reader напрямую — это работает везде, где есть Web Streams.
 */
async function* readStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();

  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    reader.releaseLock();
  }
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

  const init: ResponseInit = {
    status: raw.status,
    ...(raw.statusText === undefined ? {} : { statusText: raw.statusText }),
    headers,
  };

  const body = raw.body;

  if (isByteBody(body)) {
    // Размер известен — Content-Length экономит chunked.
    if (!headers.has('content-length')) {
      headers.set(
        'content-length',
        String(typeof body === 'string' ? byteLength(body) : body.byteLength),
      );
    }
    return new Response(body, init);
  }

  if (body === null) {
    return new Response(null, init);
  }

  return new Response(iterableToStream(body), init);
}

function isByteBody(body: RawBody): body is string | Uint8Array<ArrayBuffer> {
  return typeof body === 'string' || body instanceof Uint8Array;
}

// Один энкодер на модуль: TextEncoder — Web-стандарт, node:* в ядре нет.
const textEncoder = new TextEncoder();

function byteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

/** Из запроса: какие subprotocol'ы клиент предложил в Sec-WebSocket-Protocol. */
function offeredSubprotocols(request: RequestLike): string[] {
  const header = request.headers.get('sec-websocket-protocol');
  if (header === null) return [];

  return header
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * Whitelist заголовков handshake-ответа. Сейчас разрешён только subprotocol:
 * расширения (permessage-deflate) — позже, отдельным решением.
 */
const HANDSHAKE_HEADER_WHITELIST = new Set(['sec-websocket-protocol']);

function filterHandshakeHeaders(
  headers: readonly (readonly [string, string])[] | undefined,
): (readonly [string, string])[] {
  if (headers === undefined) return [];

  return headers.filter(([key]) => HANDSHAKE_HEADER_WHITELIST.has(key.toLowerCase()));
}

/** AsyncIterable -> ReadableStream: тело уходит клиенту по мере готовности. */
function iterableToStream(body: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await iterator.next();
      if (chunk.done === true) {
        controller.close();
        return;
      }
      controller.enqueue(chunk.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}
