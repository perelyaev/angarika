import { Context } from './context.js';
import type { AuthPort, Guard } from './auth.js';
import { HttpError } from './errors.js';
import type { ErrorCode } from './errors.js';
import type { FeatureDefinition, FeatureHealth, FeatureMigration } from './feature.js';
import { FeatureHost } from './feature-host.js';
import { nullLogger, type LoggerPort } from './logger.js';
import type { RequestMetricsPort } from './metrics.js';
import { defaultMessages, type Messages, type MessagesOverride } from './messages.js';
import type { RawResponse, RequestLike } from './http.js';
import { type Middleware } from './middleware.js';
import { standardSchemaValidator, type ValidatorPort } from './ports.js';
import { assertSchemas, assertWebSocketMessages, setQueryArrays } from './request-helpers.js';
import { RequestPipeline } from './request-pipeline.js';
import { Router, type Handler, type RouteInfo, type RouteSchemas } from './router.js';
import type { StandardSchemaV1 } from './schema.js';
import type { TracerPort } from './tracing.js';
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
  /** Трассировка запросов (OpenTelemetry-адаптер); по умолчанию выключена. */
  tracer?: TracerPort;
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

function assertLoggerPort(logger: LoggerPort): void {
  const candidate = logger as unknown as Record<string, unknown>;
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    if (typeof candidate[method] !== 'function') {
      throw new TypeError(`App: logger.${method} должен быть функцией`);
    }
  }
}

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
  private readonly validateResponses: boolean;
  /** Один порт на приложение: guard'ы получают результат через ctx.principal. */
  private readonly auth: AuthPort | undefined;
  /** Порт логирования: доступен транспорту для WS-событий. */
  private loggerPort: LoggerPort;
  /** true — logger задан приложением/транспортом, serve() не включает дефолт. */
  private loggerExplicit: boolean;
  /** Handler-ы, которым нужно сырое тело без parseBody. */
  private readonly rawBodyHandlers = new WeakSet<Handler>();
  private readonly featureHost = new FeatureHost();
  private readonly pipeline: RequestPipeline;

  constructor(options: AppOptions = {}) {
    this.validateResponses = options.validateResponses === true;
    this.auth = options.auth;
    if (options.logger !== undefined) assertLoggerPort(options.logger);
    this.loggerPort = options.logger ?? nullLogger;
    this.loggerExplicit = options.logger !== undefined;
    const validator = options.validator ?? standardSchemaValidator;
    const messages: Messages = { ...defaultMessages, ...options.messages };
    const notFound = Object.freeze(new HttpError(404, messages.not_found, { code: 'not_found' }));
    this.pipeline = new RequestPipeline({
      router: this.router,
      middlewares: this.middlewares,
      validator,
      auth: this.auth,
      messages,
      notFound,
      rawBodyHandlers: this.rawBodyHandlers,
      logger: this.loggerPort,
      metrics: options.metrics,
      tracer: options.tracer,
    });
  }

  /** Логгер приложения: транспорт и WS-слой пишут через него. */
  get logger(): LoggerPort {
    return this.loggerPort;
  }

  /** Был ли logger задан явно (createApp/setLogger). */
  get loggerConfigured(): boolean {
    return this.loggerExplicit;
  }

  /**
   * Подменяет логгер после создания. Нужен транспорту: `serve()` включает
   * stdout-логи по умолчанию, не меняя явно настроенный logger приложения.
   */
  setLogger(logger: LoggerPort): this {
    assertLoggerPort(logger);
    this.loggerPort = logger;
    this.loggerExplicit = true;
    this.pipeline.setLogger(logger);
    return this;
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
    if (this.featureHost.started || this.featureHost.starting) {
      throw new Error('App: mount после start запрещён');
    }
    if (this.featureHost.has(feature)) {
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
    this.featureHost.add(feature.name, feature, instance);
    return this;
  }

  /** Запускает фичи в порядке монтирования; идемпотентно. */
  async start(): Promise<void> {
    await this.featureHost.start();
  }

  /** Останавливает фичи в обратном порядке; идемпотентно. */
  async stop(): Promise<void> {
    await this.featureHost.stop();
  }

  /** Диагностический агрегат health() фич; ядро не публикует его само. */
  async health(): Promise<FeatureHealth> {
    return this.featureHost.health();
  }

  /** Декларации миграций смонтированных фич; SQL исполняет хост. */
  featureMigrations(): readonly FeatureMigration[] {
    return this.featureHost.migrations();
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
      setQueryArrays(routeSchemas, queryArrays);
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
    return this.pipeline.fetch(request);
  }

  /**
   * Апгрейд WebSocket: тот же middleware-пайплайн, что и у обычных запросов.
   * Auth на сокете работает бесплатно: middleware на /chat бросает 401 —
   * апгрейд отклоняется обычным HTTP-ответом, сокет не создаётся.
   */
  async upgrade(request: RequestLike): Promise<UpgradeDecision> {
    return this.pipeline.upgrade(request);
  }

  /**
   * Быстрый путь: отдаём «сырой» ответ без Response.
   * Поведение то же, что у fetch — разница только в том, кто собирает ответ.
   */
  async handle(request: RequestLike, options: HandleOptions = {}): Promise<RawResponse> {
    return this.pipeline.handle(request, options);
  }
}

export function createApp(options: AppOptions = {}): App {
  return new App(options);
}

export { REQUEST_ID_PATTERN, createRequestId } from './request-helpers.js';
