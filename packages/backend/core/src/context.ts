import type { AuthPort, Principal } from './auth.js';
import { expectedHttpError, toHttpError } from './errors.js';
import type { RequestLike } from './http.js';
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

const EMPTY_RESPONSE_HEADERS: Readonly<Record<string, string>> = Object.freeze({});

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

  /** null/undefined — ещё не читали; отдельный флаг нужен для пустого тела. */
  #bodyParsed = false;
  #bodyPromise: Promise<unknown> | undefined;

  /**
   * Значения, прошедшие схемы роута (после middleware, до хендлера).
   * body дублируется в ctx.body для привычного доступа.
   *
   * Ленивый: у роутов без схем объект не создаётся; геттер сохраняет
   * привычный `ctx.input.query` для тех, кому он нужен.
   */
  #input?: { body?: unknown; query?: unknown; headers?: unknown };

  get input(): { body?: unknown; query?: unknown; headers?: unknown } {
    return (this.#input ??= {});
  }

  /** Кэш URL: path/query — одно и то же представление запроса. */
  #url?: URL;

  /** Ленивый: Map создаётся только если middleware реально положил состояние. */
  #state?: Map<string, unknown>;

  /** Заголовки ответа, которые middleware добавляет к любому ответу. */
  #responseHeaders?: Record<string, string>;

  setResponseHeader(name: string, value: string): void {
    (this.#responseHeaders ??= {})[name] = value;
  }

  get responseHeaders(): Readonly<Record<string, string>> {
    return this.#responseHeaders ?? EMPTY_RESPONSE_HEADERS;
  }

  /** Словарь приложения: сообщения для клиента, не логи. */
  readonly #messages: Messages;

  /** Порт аутентификации: один на приложение, guard'ы его не видят. */
  readonly #auth: AuthPort | undefined;

  /** Кэш ленивого principal: undefined — ещё не вычисляли, null — не аутентифицирован. */
  #principal: Principal | null | undefined;

  constructor(
    request: RequestLike,
    params: Params,
    requestId: string,
    messages: Messages = defaultMessages,
    auth?: AuthPort,
  ) {
    this.request = request;
    this.params = params;
    this.requestId = requestId;
    this.#messages = messages;
    this.#auth = auth;
  }

  /** Тексты для клиента — guard'ы бросают HttpError с ними. */
  get messages(): Messages {
    return this.#messages;
  }

  /**
   * Аутентифицированный субъект, лениво: verify — чистые вычисления (HMAC),
   * поэтому sync допустим. Кэш на запрос; роуты без auth-логики не платят
   * за verify, а токен при этом валиден для любого роута — семантика ровнее,
   * чем «principal только там, где guards».
   */
  get principal(): Principal | null {
    if (this.#principal !== undefined) return this.#principal;

    const token = extractBearerToken(this.request);
    this.#principal = token === null || this.#auth === undefined ? null : this.#auth.verify(token);

    return this.#principal;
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
    return (this.#url ??= new URL(this.request.url));
  }

  get path(): string {
    return this.url.pathname;
  }

  /** IP клиента; null, если транспорт его не вычислил. */
  get ip(): string | null {
    return this.request.ip ?? null;
  }

  /** Хост запроса; транспорт санитизирует его и отдаёт отдельно от url. */
  get host(): string | null {
    return this.request.host ?? null;
  }

  /** Сигнал остановки сервера (если транспорт его передал). */
  get signal(): AbortSignal | undefined {
    return this.request.signal;
  }

  get query(): URLSearchParams {
    return this.url.searchParams;
  }

  header(name: string): string | null {
    return this.request.headers.get(name);
  }

  /** Читает тело: JSON при application/json, иначе текст. */
  parseBody(): Promise<unknown> {
    // Пустое тело — тоже результат: null не должен означать «не читали».
    if (this.#bodyParsed) return Promise.resolve(this.body);
    if (this.#bodyPromise !== undefined) return this.#bodyPromise;

    this.#bodyPromise = this.#readBody().then((body) => {
      this.body = body;
      this.#bodyParsed = true;
      return body;
    });

    return this.#bodyPromise;
  }

  async #readBody(): Promise<unknown> {
    const type = this.header('content-type') ?? '';
    const method = this.method;

    if (method === 'GET' || method === 'HEAD') return null;

    if (type.includes('application/json')) {
      const text = await this.request.text();

      // Гейт «парсеры не бросают»: битый вход — это 400, а не 500 со стеком.
      // JSON.parse — единственный парсер на этом пути, который умеет бросать.
      try {
        return text === '' ? null : JSON.parse(text);
      } catch {
        throw expectedHttpError(400, this.#messages.invalid_body, { code: 'invalid_body' });
      }
    }

    if (type.includes('application/x-www-form-urlencoded')) {
      const text = await this.request.text();
      return Object.fromEntries(new URLSearchParams(text));
    }

    return this.request.text();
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
    const base = new URL(this.request.url);
    const target = new URL(url, base);
    // Относительный/protocol-relative ввод не должен уводить на чужой origin:
    // парсер сам снимает пробелы и трактует `\` как `/`, поэтому проверяем
    // итоговый origin, а не префикс строки. Явный абсолютный URL разрешён.
    const absolute = /^[a-z][a-z0-9+.-]*:/iu.test(url);
    if (absolute) {
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        throw new TypeError('ctx.redirect: абсолютный redirect поддерживает только http(s)');
      }
    } else if (target.origin !== base.origin) {
      throw new TypeError('ctx.redirect: относительный redirect не может менять origin');
    }

    return Response.redirect(target.href, status);
  }
}

/**
 * Токен из `Authorization: Bearer ...`; null — токена нет или схема другая.
 * Cookie и прочие источники — позже, отдельным решением (свой парсер — код
 * безопасности, делаем, когда реально понадобится).
 */
function extractBearerToken(request: RequestLike): string | null {
  const header = request.headers.get('authorization');
  if (header === null) return null;

  const [scheme, ...rest] = header.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== 'bearer' || rest.length === 0) return null;

  return rest.join(' ');
}
