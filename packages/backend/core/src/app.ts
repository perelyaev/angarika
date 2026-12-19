import { Context } from './context.js';
import type { AuthPort, Guard } from './auth.js';
import { HttpError, toHttpError, toRawErrorResponse, expectedHttpError } from './errors.js';
import type { ErrorCode } from './errors.js';
import type {
  FeatureDefinition,
  FeatureHealth,
  FeatureHealthStatus,
  FeatureInstance,
  FeatureMigration,
} from './feature.js';
import { nullLogger, type LoggerPort, type LogLevel } from './logger.js';
import type { RequestMetricsPort } from './metrics.js';
import { defaultMessages, type Messages, type MessagesOverride } from './messages.js';
import type { RawBody, RawResponse, RequestLike } from './http.js';
import { runMiddleware, type Middleware } from './middleware.js';
import { standardSchemaValidator, type ValidatorPort } from './ports.js';
import { LiteResponse } from './response.js';
import { Router, type Handler, type RouteInfo, type RouteSchemas } from './router.js';
import type { StandardSchemaV1 } from './schema.js';
import type { SocketHandler, UpgradeDecision, WebSocketMessageSchemas } from './ws.js';

export type RouteMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

/** Опции приложения: порты и словарь сообщений. */
export interface AppOptions {
  /** Порт валидации: TS по умолчанию, Rust/WASM — подменой этого объекта. */
  validator?: ValidatorPort;
  /** Порт аутентификации: один на приложение, guard'ы его не видят. */
  auth?: AuthPort;
  /** Порт логирования: по умолчанию ядро молчит (nullLogger). */
  logger?: LoggerPort;
  /** Метрики запросов; по умолчанию выключены. */
  metrics?: RequestMetricsPort;
  /** Частичный override сообщений для клиента; остальные остаются дефолтными. */
  messages?: MessagesOverride;
  /** Dev-режим: проверять ответы против response-схемы и логировать расхождения. */
  validateResponses?: boolean;
}

/** Опции вызова handle(): канал нужен логам, чтобы отличать HTTP/MCP/WS. */
export interface HandleOptions {
  channel?: string;
}

/**
 * Контекст роута с типами, выведенными из схем.
 *
 * B — из body-схемы (без схемы остаётся unknown: тело всё равно распарсено).
 * Q/H — из query/headers; без схемы это undefined, потому что значения не
 * заполняются. Conditional types здесь намеренно нет: пересечение с Context
 * сохраняет вывод и не превращает ошибки в never.
 */
export type TypedRouteContext<B = unknown, Q = undefined, H = undefined> = Context & {
  body: B;
  input: { query: Q; headers: H };
};

/**
 * Декларативный роут: схемы входа, guard'ы и хендлер.
 *
 * Порядок исполнения: app.use → guards → валидация → хендлер. Auth отвечает
 * 401 раньше 400, хендлер гарантированно получает проверенные данные.
 */
export interface RouteOptions<B = unknown, Q = undefined, H = undefined> {
  /** Не парсить тело: handler читает сырые байты (webhook-подпись). */
  rawBody?: boolean;
  body?: StandardSchemaV1<unknown, B>;
  query?: StandardSchemaV1<unknown, Q>;
  headers?: StandardSchemaV1<unknown, H>;
  /**
   * Схема ответа: попадает в IR для OpenAPI и типизированного клиента.
   * Рантайм-проверка — только при validateResponse/dev-режиме.
   */
  response?: StandardSchemaV1;
  /** Проверять ответ против response-схемы; `false` отключает глобальный флаг. */
  validateResponse?: boolean;
  /** Человеческое описание: OpenAPI, MCP-инструменты, админка. */
  description?: string;
  /** Коды ошибок маршрута: errors.ts клиента, документация. */
  errors?: readonly ErrorCode[];
  /**
   * Query-ключи-массивы: `?ids=1&ids=2` → `['1','2']`, даже для одного
   * значения. Скаляры при дубликате сохраняют «последний побеждает».
   */
  queryArrays?: readonly string[];
  /** Декларативные проверки доступа: метаданные уходят в IR. */
  guards?: readonly Guard[];
  handler: (ctx: TypedRouteContext<B, Q, H>) => unknown;
}

/**
 * Маркер «хендлер не выполнялся»: middleware мог не вызвать next().
 * Символ, а не undefined, чтобы не путать с явным `return undefined` из хендлера.
 */
const NOT_HANDLED: unique symbol = Symbol('not-handled');

/**
 * Готовый Set для query-ключей-массивов роута: строится при регистрации,
 * а не на каждом запросе (две аллокации Set в горячем пути).
 */
const queryArraySets = new WeakMap<object, ReadonlySet<string>>();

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
  private readonly validator: ValidatorPort;
  private readonly validateResponses: boolean;
  /** Один порт на приложение: guard'ы получают результат через ctx.principal. */
  private readonly auth: AuthPort | undefined;
  /** Порт логирования: доступен транспорту для WS-событий. */
  private readonly loggerPort: LoggerPort;
  readonly #metrics: RequestMetricsPort | undefined;
  /** Итоговый словарь: дефолты + частичный override приложения. */
  private readonly messages: Messages;
  /**
   * 404 создаётся один раз на приложение: `new Error()` снимает стек, а
   * маршрут бьют тысячами запросов в секунду. Object.freeze — потому что
   * объект общий: middleware не должен дописывать в него details.
   */
  private readonly notFound: HttpError;
  /** Handler-ы, которым нужно сырое тело без parseBody. */
  private readonly rawBodyHandlers = new WeakSet<Handler>();
  private readonly features: {
    readonly name: string;
    readonly source: object;
    readonly instance: FeatureInstance;
    started: boolean;
  }[] = [];
  private started = false;
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;

  constructor(options: AppOptions = {}) {
    this.validator = options.validator ?? standardSchemaValidator;
    this.validateResponses = options.validateResponses === true;
    this.auth = options.auth;
    this.loggerPort = options.logger ?? nullLogger;
    this.#metrics = options.metrics;
    this.messages = { ...defaultMessages, ...options.messages };
    this.notFound = Object.freeze(
      new HttpError(404, this.messages.not_found, { code: 'not_found' }),
    );
  }

  /** Логгер приложения: транспорт и WS-слой пишут через него. */
  get logger(): LoggerPort {
    return this.loggerPort;
  }

  use(...items: Middleware[]): this {
    this.middlewares.push(...items);
    return this;
  }

  /**
   * Монтирует фичу: маршруты регистрируются сразу (additive), lifecycle
   * остаётся до start(). Зависимости передаются обычным объектом; по имени
   * фичи ничего не ищется.
   */
  mount<Deps extends object>(feature: FeatureDefinition<Deps>, deps: Deps): this {
    if (this.started || this.startPromise !== undefined) {
      throw new Error('App: mount после start запрещён');
    }
    if (this.features.some((entry) => entry.source === feature)) {
      throw new TypeError(`App: фича ${feature.name} уже смонтирована`);
    }

    const instance = feature.create(deps);
    if (instance.routes !== undefined) {
      for (const route of instance.routes) {
        if (route.method === 'WS') {
          this.ws(route.path, {
            handler: route.handler,
            ...(route.messages === undefined ? {} : { messages: route.messages }),
          });
        } else {
          this.addRoute(route.method, route.path, {
            handler: route.handler,
            ...(route.rawBody === true ? { rawBody: true } : {}),
            ...(route.description === undefined ? {} : { description: route.description }),
          });
        }
      }
    }
    this.features.push({ name: feature.name, source: feature, instance, started: false });
    return this;
  }

  /** Запускает фичи в порядке монтирования; идемпотентно. */
  async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise !== undefined) return this.startPromise;
    if (this.stopPromise !== undefined) await this.stopPromise;

    const starting = this.#startFeatures();
    this.startPromise = starting;
    try {
      await starting;
    } finally {
      if (this.startPromise === starting) this.startPromise = undefined;
    }
  }

  async #startFeatures(): Promise<void> {
    const startedNow: { name: string; instance: FeatureInstance; started: boolean }[] = [];
    try {
      for (const feature of this.features) {
        if (feature.started) continue;
        await feature.instance.start?.();
        feature.started = true;
        startedNow.push(feature);
      }
      this.started = true;
    } catch (error) {
      for (let index = startedNow.length - 1; index >= 0; index -= 1) {
        const feature = startedNow[index];
        if (feature === undefined) continue;
        try {
          await feature.instance.stop?.();
        } catch {
          // Ошибка rollback не должна скрывать исходную ошибку start.
        } finally {
          feature.started = false;
        }
      }
      throw error;
    }
  }

  /** Останавливает фичи в обратном порядке; идемпотентно. */
  async stop(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise;
    if (this.startPromise !== undefined) {
      try {
        await this.startPromise;
      } catch {
        // start уже откатил запущенные фичи.
      }
    }

    const stopping = this.#stopFeatures();
    this.stopPromise = stopping;
    try {
      await stopping;
    } finally {
      if (this.stopPromise === stopping) this.stopPromise = undefined;
    }
  }

  async #stopFeatures(): Promise<void> {
    const errors: unknown[] = [];
    for (let index = this.features.length - 1; index >= 0; index -= 1) {
      const feature = this.features[index];
      if (!feature?.started) continue;
      try {
        await feature.instance.stop?.();
      } catch (error) {
        errors.push(error);
      } finally {
        feature.started = false;
      }
    }
    this.started = false;
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'App: ошибка остановки фич');
  }

  /** Диагностический агрегат health() фич; ядро не публикует его само. */
  async health(): Promise<FeatureHealth> {
    const checks: Record<string, FeatureHealthStatus> = {};
    const reports: Record<string, FeatureHealth> = {};
    let status: FeatureHealthStatus = 'ok';
    const rank: Record<FeatureHealthStatus, number> = { ok: 0, degraded: 1, unavailable: 2 };

    for (const feature of this.features) {
      let health: FeatureHealth;
      if (!feature.started) {
        health = { status: 'unavailable' };
      } else if (feature.instance.health === undefined) {
        health = { status: 'ok' };
      } else {
        try {
          health = await feature.instance.health();
        } catch {
          health = { status: 'unavailable' };
        }
      }
      checks[feature.name] = health.status;
      reports[feature.name] = health;
      if (rank[health.status] > rank[status]) status = health.status;
    }
    return { status, checks, details: { features: reports } };
  }

  /** Декларации миграций смонтированных фич; SQL исполняет хост. */
  featureMigrations(): readonly FeatureMigration[] {
    return this.features.flatMap((feature) => feature.instance.migrations ?? []);
  }

  on<B = unknown, Q = undefined, H = undefined>(
    method: RouteMethod,
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  on(method: 'WS', path: string, handler: SocketHandler): this;
  on(method: RouteMethod, path: string, handler: Handler): this;
  on(
    method: RouteMethod | 'WS',
    path: string,
    handlerOrOptions: Handler | SocketHandler | RouteOptions,
  ): this {
    this.addRoute(method, path, handlerOrOptions);
    return this;
  }

  /** Единая точка регистрации: разбирает форму «хендлер или конфиг». */
  private addRoute(
    method: RouteMethod | 'WS',
    path: string,
    handlerOrOptions: Handler | SocketHandler | RouteOptions,
  ): void {
    if (typeof handlerOrOptions === 'function') {
      this.router.add(method, path, handlerOrOptions as unknown as Handler);
      return;
    }

    const {
      handler,
      guards,
      description,
      errors,
      queryArrays,
      validateResponse,
      rawBody,
      ...schemas
    } = handlerOrOptions;

    // Правило «валидация аргументов на границе»: не-схема падает при
    // регистрации, с именем роута и поля, а не TypeError из глубины валидатора.
    assertSchemas(path, schemas);

    // Guards без auth-порта — ошибка конфигурации: guard'ы читают ctx.principal,
    // а без порта он всегда null и любой requireAuth даст 401 на каждом запросе.
    if (guards !== undefined && guards.length > 0 && this.auth === undefined) {
      throw new TypeError(`Роут ${path}: guards требуют auth-порт в createApp({ auth })`);
    }

    // Rest-объект всегда непустой по типу, но без схем он пуст — в IR
    // пустой schemas: {} выглядел бы как объявленная схема.
    const routeSchemas: RouteSchemas | undefined =
      schemas.body !== undefined ||
      schemas.query !== undefined ||
      schemas.headers !== undefined ||
      schemas.response !== undefined
        ? queryArrays === undefined
          ? schemas
          : { ...schemas, queryArrays }
        : undefined;

    if (routeSchemas !== undefined && (validateResponse ?? this.validateResponses)) {
      routeSchemas.validateResponse = true;
    }

    // Set для query-массивов строится один раз: в validateSchemas он нужен
    // на каждый запрос, но содержимое от запроса не зависит.
    if (routeSchemas !== undefined && queryArrays !== undefined) {
      queryArraySets.set(routeSchemas, new Set(queryArrays));
    }

    // TypedRouteContext уже, чем Context (body/query выведены из схем), поэтому
    // приведение действительно нужно: внутри ядра хендлер вызывается с обычным
    // Context. Линтер сравнивает сигнатуры без учёта Q=undefined.
    this.router.add(
      method,
      path,
      handler as unknown as Handler,
      routeSchemas,
      guards,
      description,
      undefined,
      errors,
    );
    if (rawBody === true) this.rawBodyHandlers.add(handler as unknown as Handler);
  }

  /** WebSocket-роут — сахар над on('WS', ...), но именно он задаёт DX. */
  ws(
    path: string,
    handlerOrOptions:
      | SocketHandler
      | {
          guards?: readonly Guard[];
          messages?: WebSocketMessageSchemas;
          handler: SocketHandler;
        },
  ): this {
    if (typeof handlerOrOptions === 'function') {
      this.router.add('WS', path, handlerOrOptions as unknown as Handler);
      return this;
    }

    const { handler, guards, messages } = handlerOrOptions;

    assertWebSocketMessages(path, messages);

    if (guards !== undefined && guards.length > 0 && this.auth === undefined) {
      throw new TypeError(`Роут WS ${path}: guards требуют auth-порт в createApp({ auth })`);
    }

    this.router.add(
      'WS',
      path,
      handler as unknown as Handler,
      undefined,
      guards,
      undefined,
      messages,
    );
    return this;
  }

  /** Есть ли WS-роуты: транспорт использует это для диагностики при старте. */
  hasWebSocketRoutes(): boolean {
    return this.router.hasWebSocketRoutes();
  }

  /**
   * IR: пути, методы и схемы без рантайма.
   *
   * Один обход trie — источник для генератора клиента, OpenAPI, админки и MCP.
   * Форма зафиксирована в api.md (experimental).
   */
  routes(): RouteInfo[] {
    return this.router.inspect();
  }

  get<B = unknown, Q = undefined, H = undefined>(
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  get(path: string, handler: Handler): this;
  get(path: string, handlerOrOptions: Handler | RouteOptions): this {
    this.addRoute('GET', path, handlerOrOptions);
    return this;
  }

  post<B = unknown, Q = undefined, H = undefined>(
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  post(path: string, handler: Handler): this;
  post(path: string, handlerOrOptions: Handler | RouteOptions): this {
    this.addRoute('POST', path, handlerOrOptions);
    return this;
  }

  put<B = unknown, Q = undefined, H = undefined>(
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  put(path: string, handler: Handler): this;
  put(path: string, handlerOrOptions: Handler | RouteOptions): this {
    this.addRoute('PUT', path, handlerOrOptions);
    return this;
  }

  patch<B = unknown, Q = undefined, H = undefined>(
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  patch(path: string, handler: Handler): this;
  patch(path: string, handlerOrOptions: Handler | RouteOptions): this {
    this.addRoute('PATCH', path, handlerOrOptions);
    return this;
  }

  delete<B = unknown, Q = undefined, H = undefined>(
    path: string,
    options: RouteOptions<B, Q, H>,
  ): this;
  delete(path: string, handler: Handler): this;
  delete(path: string, handlerOrOptions: Handler | RouteOptions): this {
    this.addRoute('DELETE', path, handlerOrOptions);
    return this;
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
    const requestId = inboundRequestId(request) ?? nextRequestId();
    // URL нужен не только для pathname, но и для query в handshake, поэтому
    // парсится всегда; pathname берём готовым, если транспорт его отдал.
    const url = new URL(request.url);
    const pathname = request.pathname ?? url.pathname;
    const match = this.router.match('WS', pathname);
    const ctx = new Context(request, match?.params ?? {}, requestId, this.messages, this.auth);

    try {
      if (!match) {
        throw this.notFound;
      }

      const result = await runMiddleware(
        ctx,
        this.middlewares,
        () => Promise.resolve(),
        this.messages,
      );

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
              error: this.messages.upgrade_forbidden,
              code: 'forbidden',
              requestId,
            }),
          },
        };
      }

      // Guards WS-роута: тот же контракт, что у HTTP (401/403), до accept.
      if (match.guards !== undefined) {
        for (const guard of match.guards) guard.check(ctx);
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
              error: this.messages.invalid_subprotocol,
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
        requestId,
        handshake: {
          params: match.params,
          query: url.searchParams,
          headers: request.headers,
          // Снимок: guard'ы уже отработали, principal вычислен лениво.
          principal: ctx.principal,
        },
        ...(subprotocol === undefined ? {} : { subprotocol }),
        ...(handshakeHeaders.length === 0 ? {} : { headers: handshakeHeaders }),
      };
    } catch (error) {
      return { type: 'reject', response: toRawErrorResponse(error, requestId, this.messages) };
    }
  }

  /**
   * Быстрый путь: отдаём «сырой» ответ без Response.
   *
   * Используется Node-адаптером, чтобы не платить за конструктор Response
   * и чтение его тела на каждом запросе. Поведение то же, что у fetch —
   * разница только в том, кто собирает итоговый ответ.
   */
  async handle(request: RequestLike, options: HandleOptions = {}): Promise<RawResponse> {
    const startedAt = Date.now();
    const requestId = inboundRequestId(request) ?? nextRequestId();
    // Транспорт может отдать путь готовым — тогда не парсим URL ради одного pathname.
    const pathname = request.pathname ?? new URL(request.url).pathname;
    const match = this.router.match(request.method, pathname);

    const ctx = new Context(request, match?.params ?? {}, requestId, this.messages, this.auth);
    const method = request.method;

    try {
      let result: unknown = NOT_HANDLED;

      const execute = async (): Promise<void> => {
        // У GET/HEAD тела нет: не дёргаем parseBody и не создаём промис зря.
        if (
          method !== 'GET' &&
          method !== 'HEAD' &&
          !(match !== null && this.rawBodyHandlers.has(match.handler))
        ) {
          await ctx.parseBody();
        }

        if (!match) {
          throw this.notFound;
        }

        // Порядок: app.use → guards → валидация → хендлер.
        // 401 раньше 400, хендлер получает и проверенный доступ, и данные.
        if (match.guards !== undefined) {
          for (const guard of match.guards) guard.check(ctx);
        }

        // Валидация — после middleware и до хендлера: auth отвечает 401 раньше,
        // а хендлер гарантированно получает проверенные данные.
        if (match.schemas !== undefined) {
          validateSchemas(ctx, match.schemas, this.validator, this.messages);
        }

        result = await match.handler(ctx);
      };

      // Без middleware не нужен ни dispatch, ни замыкание на каждый запрос.
      if (this.middlewares.length === 0) {
        await execute();
      } else {
        await runMiddleware(ctx, this.middlewares, execute, this.messages);
      }

      // Middleware может замкнуть цепочку, не вызвав next(): тогда ответа нет,
      // и это 204, а не JSON-пустота. Явный return undefined из хендлера —
      // другое дело, он даёт JSON null.
      if (
        result !== NOT_HANDLED &&
        match?.schemas?.validateResponse === true &&
        match.schemas.response !== undefined &&
        !(result instanceof Response) &&
        !(result instanceof LiteResponse)
      ) {
        this.checkResponse(match.schemas.response, result, pathname);
      }

      const response: RawResponse = mergeResponseHeaders(
        result === NOT_HANDLED
          ? { status: 204, headers: [['x-request-id', requestId]], body: null }
          : toRawResponse(result, requestId),
        ctx.responseHeaders,
      );

      if (this.loggerPort !== nullLogger || this.#metrics !== undefined) {
        this.logRequest({
          method,
          path: pathname,
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestId,
          channel: options.channel ?? 'http',
        });
      }

      return response;
    } catch (error) {
      const response = mergeResponseHeaders(
        toRawErrorResponse(error, requestId, this.messages),
        ctx.responseHeaders,
      );

      // Непойманное исключение: одна запись с error + стек, отдельной
      // «доступ + ошибка» пары на каждый 500 нет.
      if (this.loggerPort !== nullLogger || this.#metrics !== undefined) {
        this.logRequest({
          method,
          path: pathname,
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestId,
          channel: options.channel ?? 'http',
          ...(error instanceof Error
            ? { error: error.message, stack: error.stack ?? null }
            : { error: String(error), stack: null }),
        });
      }

      return response;
    }
  }

  /**
   * Dev-проверка ответа: не 500 и не отказ, только warn. Схема ответа — контракт
   * для клиента; расхождение нужно увидеть в разработке, но прод не ломать.
   */
  private checkResponse(schema: StandardSchemaV1, result: unknown, path: string): void {
    try {
      const validation = this.validator.validate(schema, result);

      if (!validation.ok) {
        this.loggerPort.warn('response.validation', {
          path,
          issues: validation.issues.map((issue) => issue.message).join('; '),
        });
      }
    } catch (error) {
      this.loggerPort.warn('response.validation.error', {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Одна запись на запрос, уровень из статуса. Поля — явный список:
   * заголовков и тел здесь нет по построению, «забыть» их нельзя.
   */
  private logRequest(entry: {
    method: string;
    path: string;
    status: number;
    durationMs: number;
    requestId: string;
    channel: string;
    error?: string;
    stack?: string | null;
  }): void {
    // nullLogger — дефолт; не строим объект и не платим за вызов впустую.
    this.#metrics?.recordRequest(entry.status, entry.durationMs, entry.channel, entry.method);

    if (this.loggerPort === nullLogger) return;

    const level: LogLevel = entry.status >= 500 ? 'error' : entry.status >= 400 ? 'warn' : 'info';

    this.loggerPort[level]('request', {
      method: entry.method,
      path: entry.path,
      status: entry.status,
      durationMs: entry.durationMs,
      requestId: entry.requestId,
      channel: entry.channel,
      ...(entry.error === undefined ? {} : { error: entry.error }),
      ...(entry.stack === undefined ? {} : { stack: entry.stack }),
    });
  }
}

export function createApp(options: AppOptions = {}): App {
  return new App(options);
}

/**
 * Результат хендлера -> «сырой» ответ.
 *
 * Для лёгких Response от ctx.json/ctx.text тело берём без всякой сборки —
 * в нём уже лежит строка. Настоящий Response с телом отдаём потоком: читать
 * его в память целиком нельзя — хендлер мог вернуть прокси или файл.
 */
function mergeResponseHeaders(
  response: RawResponse,
  headers: Readonly<Record<string, string>>,
): RawResponse {
  const entries = Object.entries(headers);
  if (entries.length === 0) return response;

  const existing = new Set(response.headers.map(([name]) => name.toLowerCase()));
  return {
    ...response,
    headers: [
      ...response.headers,
      ...entries.filter(([name]) => !existing.has(name.toLowerCase())),
    ],
  };
}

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
    // Отмена нужна и при нормальном EOF: она освобождает Web Stream,
    // а через Readable.toWeb — file descriptor статики. Без неё обрыв
    // клиента оставлял бы открытые файлы.
    try {
      await reader.cancel();
    } catch {
      // Поток уже закрыт/отменён — освобождать нечего.
    }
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

/** Маска входящего x-request-id; общая с клиентскими генераторами. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/u;

/**
 * Входящий x-request-id принимаем только в безопасном ASCII-диапазоне.
 * Пробелы, переводы строк и не-ASCII не отклоняют запрос — просто
 * заменяются сгенерированным id.
 */
function inboundRequestId(request: RequestLike): string | undefined {
  const value = request.headers.get('x-request-id');
  return value !== null && REQUEST_ID_PATTERN.test(value) ? value : undefined;
}

/**
 * Транспорт может сгенерировать requestId для ответа, который не проходит
 * через app.handle (например, 413 на уровне чтения тела).
 */
export function createRequestId(): string {
  return nextRequestId();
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

/**
 * Прогоняет схемы роута. Sync-only: спецификация Standard Schema допускает
 * промис, но в декларативном режиме async-схемы дают ветвление в горячем пути.
 * Для них есть контекстный `ctx.validate()` — он тоже sync, но позиция явная.
 */
function validateSchemas(
  ctx: Context,
  schemas: RouteSchemas,
  validator: ValidatorPort,
  messages: Messages,
): void {
  if (schemas.body !== undefined) {
    ctx.body = runSchema(validator, schemas.body, ctx.body, messages);
  }

  if (schemas.query !== undefined) {
    // Один проход по параметрам: array-ключи получают все значения, скаляры —
    // последнее вхождение (как Object.fromEntries раньше). getAll() и второй
    // Set больше не нужны: их стоимость была на каждом запросе.
    ctx.input.query = runSchema(
      validator,
      schemas.query,
      queryObject(ctx.query, queryArraySets.get(schemas)),
      messages,
    );
  }

  if (schemas.headers !== undefined) {
    ctx.input.headers = runSchema(validator, schemas.headers, headerObject(ctx.request), messages);
  }
}

/**
 * Query -> объект для схемы. Один проход, без промежуточных массивов.
 *
 * `__proto__` из строки запроса не должен менять прототип объекта: раньше
 * Object.fromEntries создавал own-свойство, теперь это делает defineProperty.
 */
function queryObject(
  query: URLSearchParams,
  arrays: ReadonlySet<string> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  if (arrays === undefined || arrays.size === 0) {
    for (const [key, value] of query) defineQueryValue(out, key, value);
    return out;
  }

  for (const [key, value] of query) {
    if (!arrays.has(key)) {
      defineQueryValue(out, key, value);
      continue;
    }

    const existing = out[key];

    if (Array.isArray(existing)) existing.push(value);
    else defineQueryValue(out, key, [value]);
  }

  return out;
}

function defineQueryValue(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }

  target[key] = value;
}

function runSchema(
  validator: ValidatorPort,
  schema: StandardSchemaV1,
  value: unknown,
  messages: Messages,
): unknown {
  let result: ReturnType<ValidatorPort['validate']>;

  try {
    result = validator.validate(schema, value);
  } catch (error) {
    const httpError = toHttpError(error, messages);
    if (httpError !== null) throw httpError;
    throw error;
  }

  if (!result.ok) {
    // Один throw без стека: ожидаемый 400 — нормальный исход.
    throw expectedHttpError(400, messages.validation_error, {
      code: 'validation_error',
      issues: result.issues,
    });
  }

  return result.value;
}

/** Заголовки как объект для схемы: нужен перебор, а HeadersLike его не обещает. */
function headerObject(request: RequestLike): Record<string, string> {
  if (request.headersEntries !== undefined) {
    return Object.fromEntries(request.headersEntries());
  }

  const headers = request.headers as unknown as Headers;
  if (typeof headers.entries === 'function') {
    return Object.fromEntries(headers.entries());
  }

  throw new HttpError(500, 'Схема headers требует перечислимых заголовков', {
    code: 'headers_not_enumerable',
  });
}

/** Регистрация схемы: не-схема должна падать здесь, а не на первом запросе. */
function assertSchemas(path: string, schemas: RouteSchemas): void {
  for (const field of ['body', 'query', 'headers', 'response'] as const) {
    const schema = schemas[field];
    if (schema === undefined) continue;

    if (!isStandardSchema(schema)) {
      throw new TypeError(
        `Роут ${path}: поле ${field} должно быть Standard Schema (объект с ~standard.validate)`,
      );
    }
  }
}

/**
 * Контракт WS-сообщений проверяется при регистрации, но не на каждом кадре:
 * runtime-вход в ws-хендлер остаётся сырым (парсинг — ответственность хендлера).
 * Иначе не-схема просто не попадёт в IR и упадёт позже в генераторе клиента.
 */
function assertWebSocketMessages(
  path: string,
  messages: WebSocketMessageSchemas | undefined,
): void {
  if (messages === undefined) return;

  for (const field of ['inbound', 'outbound'] as const) {
    const schema = messages[field];
    if (schema === undefined) continue;

    if (!isStandardSchema(schema)) {
      throw new TypeError(
        `Роут WS ${path}: messages.${field} должно быть Standard Schema (объект с ~standard.validate)`,
      );
    }
  }
}

function isStandardSchema(schema: unknown): schema is StandardSchemaV1 {
  const props = (schema as { '~standard'?: { validate?: unknown } })['~standard'];
  return typeof props?.validate === 'function';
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
