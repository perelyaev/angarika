import type { RequestLike } from './http.js';
import { toHttpError } from './errors.js';
import { defaultMessages, type Messages } from './messages.js';
import { liteHeaders, LiteResponse } from './response.js';
import { validateStandardSchema, type StandardSchemaV1 } from './schema.js';
import type { WebSocketHandshakeOptions } from './ws.js';

/** Контекст запроса: то, что видят handler и middleware. */
export type Params = Record<string, string>;

/**
 * Коды, которые реально поддерживает Response.redirect.
 * DOM-типы разрешают любой number, а undici (node) — только эти пять,
 * поэтому сужаем здесь, чтобы не ловить расхождение на границе.
 */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

export class Context {
  /**
   * Обычно это настоящий Request. В быстром режиме адаптер может передать
   * лёгкий объект с тем же минимумом — поэтому тип здесь RequestLike, а не Request.
   */
  readonly request: RequestLike;
  readonly params: Params;
  readonly requestId: string;
  /** Тело запроса после parseBody (JSON, form, text или null). */
  body: unknown = null;

  /**
   * Значения, прошедшие схемы роута (после middleware, до хендлера).
   * body дублируется в ctx.body для привычного доступа.
   */
  readonly input: { body?: unknown; query?: unknown; headers?: unknown } = {};

  /** Ленивый: Map создаётся только если middleware реально положил состояние. */
  #state?: Map<string, unknown>;

  /** Словарь приложения: сообщения для клиента, не логи. */
  readonly #messages: Messages;

  constructor(
    request: RequestLike,
    params: Params,
    requestId: string,
    messages: Messages = defaultMessages,
  ) {
    this.request = request;
    this.params = params;
    this.requestId = requestId;
    this.#messages = messages;
  }

  /** Состояние запроса: сюда middleware кладут user, db, trace и т.п. */
  get state(): Map<string, unknown> {
    return (this.#state ??= new Map<string, unknown>());
  }

  #wsOptions: WebSocketHandshakeOptions | undefined;

  /**
   * Параметры handshake-ответа при апгрейде: выбор subprotocol и безопасные
   * заголовки. Вызывается из middleware до апгрейда — это единственная
   * легальная точка, где приложение договаривается о протоколе.
   */
  webSocket(options: WebSocketHandshakeOptions): void {
    this.#wsOptions = options;
  }

  get webSocketOptions(): WebSocketHandshakeOptions | undefined {
    return this.#wsOptions;
  }

  /**
   * Ручная валидация — для нестандартных случаев: проверка в middleware,
   * частичная проверка внутри хендлера. Основной путь — схема на роуте.
   *
   * Sync-only по той же причине, что и декларативный режим: Promise в
   * горячем пути — лишнее ветвление на каждый запрос. Классификация ошибок
   * общая с декларативным путём (toHttpError), а не своя копия.
   */
  validate<T>(schema: StandardSchemaV1<unknown, T>, value: unknown): T {
    try {
      return validateStandardSchema(schema, value);
    } catch (error) {
      const httpError = toHttpError(error, this.#messages);
      if (httpError !== null) throw httpError;
      throw error;
    }
  }

  get method(): string {
    return this.request.method;
  }

  get url(): URL {
    return new URL(this.request.url);
  }

  get path(): string {
    return this.url.pathname;
  }

  get query(): URLSearchParams {
    return this.url.searchParams;
  }

  header(name: string): string | null {
    return this.request.headers.get(name);
  }

  /** Читает тело: JSON при application/json, иначе текст. */
  async parseBody(): Promise<unknown> {
    if (this.body !== null) return this.body;

    const type = this.header('content-type') ?? '';
    const method = this.method;

    if (method === 'GET' || method === 'HEAD') {
      this.body = null;
      return null;
    }

    if (type.includes('application/json')) {
      const text = await this.request.text();
      this.body = text ? JSON.parse(text) : null;
      return this.body;
    }

    if (type.includes('application/x-www-form-urlencoded')) {
      const text = await this.request.text();
      this.body = Object.fromEntries(new URLSearchParams(text));
      return this.body;
    }

    this.body = await this.request.text();
    return this.body;
  }

  json(data: unknown, init?: ResponseInit): Response {
    const body = JSON.stringify(data);
    const headers = liteHeaders(init?.headers, 'application/json; charset=utf-8', this.requestId);

    return new LiteResponse(body, init ?? {}, headers) as unknown as Response;
  }

  text(data: string, init?: ResponseInit): Response {
    const headers = liteHeaders(init?.headers, 'text/plain; charset=utf-8', this.requestId);

    return new LiteResponse(data, init ?? {}, headers) as unknown as Response;
  }

  redirect(url: string, status: RedirectStatus = 302): Response {
    return Response.redirect(url, status);
  }
}
