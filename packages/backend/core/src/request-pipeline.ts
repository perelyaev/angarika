import type { AuthPort } from './auth.js';
import { Context } from './context.js';
import { toRawErrorResponse } from './errors.js';
import type { HttpError } from './errors.js';
import type { RawResponse, RequestLike } from './http.js';
import { nullLogger, type LoggerPort, type LogLevel } from './logger.js';
import type { Messages } from './messages.js';
import type { RequestMetricsPort } from './metrics.js';
import { runMiddleware, type Middleware } from './middleware.js';
import { MethodNotAllowedError } from './method-not-allowed.js';
import type { ValidatorPort } from './ports.js';
import {
  inboundRequestId,
  mergeResponseHeaders,
  nextRequestId,
  NOT_HANDLED,
  toRawResponse,
  toResponse,
  validateSchemas,
} from './request-helpers.js';
import { LiteResponse } from './response.js';
import type { Handler, Router } from './router.js';
import type { StandardSchemaV1 } from './schema.js';
import type { SpanPort, TracerPort } from './tracing.js';
import type { UpgradeDecision } from './ws.js';
import { upgradeWebSocket } from './ws-upgrade.js';
import { decodeParams } from './params.js';

export interface RequestPipelineDeps {
  readonly router: Router;
  readonly middlewares: Middleware[];
  readonly validator: ValidatorPort;
  readonly auth: AuthPort | undefined;
  readonly messages: Messages;
  readonly notFound: HttpError;
  readonly rawBodyHandlers: WeakSet<Handler>;
  logger: LoggerPort;
  readonly metrics: RequestMetricsPort | undefined;
  readonly tracer: TracerPort | undefined;
}

export interface HandleRequestOptions {
  readonly channel?: string;
}

interface LogEntry {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly durationMs: number;
  readonly requestId: string;
  readonly channel: string;
  readonly error?: string;
  readonly stack?: string | null;
}

/**
 * HTTP-пайплайн приложения: разбор запроса, middleware/guards/валидация,
 * вызов handler, сборка RawResponse и request-лог. Не знает о регистрации
 * маршрутов и о lifecycle фич.
 */
export class RequestPipeline {
  readonly #deps: RequestPipelineDeps;

  constructor(deps: RequestPipelineDeps) {
    this.#deps = deps;
  }

  /** Транспорт может включить логирование после создания App (serve()). */
  setLogger(logger: LoggerPort): void {
    this.#deps.logger = logger;
  }

  /** Точка входа для Fetch API: чистый Response поверх быстрого handle. */
  async fetch(request: Request): Promise<Response> {
    return toResponse(await this.handle(request));
  }

  /** WebSocket upgrade через тот же middleware-пайплайн и guards. */
  async upgrade(request: RequestLike): Promise<UpgradeDecision> {
    return upgradeWebSocket(this.#deps, request);
  }

  async handle(request: RequestLike, options: HandleRequestOptions = {}): Promise<RawResponse> {
    const deps = this.#deps;
    const startedAt = Date.now();
    const requestId = inboundRequestId(request) ?? nextRequestId();
    const pathname = request.pathname ?? new URL(request.url).pathname;
    const method = request.method;
    let span: SpanPort | undefined;
    let ctx: Context | undefined;

    try {
      const match = deps.router.match(method, pathname);
      span = this.#startSpan(
        method,
        match?.pattern ?? '<unmatched>',
        requestId,
        options.channel ?? 'http',
      );
      const context = new Context(
        request,
        match === null ? {} : decodeParams(match.params, deps.messages),
        requestId,
        deps.messages,
        deps.auth,
      );
      ctx = context;

      let result: unknown = NOT_HANDLED;

      const execute = async (): Promise<void> => {
        // 404/405 решаются до чтения тела: неизвестный маршрут не должен
        // буферизовать тело и получать 400 за битый JSON вместо 404.
        if (!match) {
          throw this.#missError(pathname);
        }

        if (method !== 'GET' && method !== 'HEAD' && !deps.rawBodyHandlers.has(match.handler)) {
          await context.parseBody();
        }

        if (match.guards !== undefined) {
          for (const guard of match.guards) guard.check(context);
        }

        if (match.schemas !== undefined) {
          validateSchemas(context, match.schemas, deps.validator, deps.messages);
        }

        result = await match.handler(context);
      };

      if (deps.middlewares.length === 0) {
        await execute();
      } else {
        await runMiddleware(context, deps.middlewares, execute, deps.messages);
      }

      if (
        result !== NOT_HANDLED &&
        match?.schemas?.validateResponse === true &&
        match.schemas.response !== undefined &&
        !(result instanceof Response) &&
        !(result instanceof LiteResponse)
      ) {
        this.#checkResponse(match.schemas.response, result, pathname);
      }

      const response: RawResponse = mergeResponseHeaders(
        result === NOT_HANDLED
          ? { status: 204, headers: [['x-request-id', requestId]], body: null }
          : toRawResponse(result, requestId),
        context.responseHeaders,
      );

      if (deps.logger !== nullLogger || deps.metrics !== undefined) {
        this.#logRequest({
          method,
          path: pathname,
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestId,
          channel: options.channel ?? 'http',
        });
      }

      this.#endSpan(span, response.status, startedAt);

      return response;
    } catch (error) {
      const raw = toRawErrorResponse(error, requestId, deps.messages);
      const withAllow: RawResponse =
        error instanceof MethodNotAllowedError
          ? { ...raw, headers: [...raw.headers, ['allow', error.allowed.join(', ')] as const] }
          : raw;
      const response = mergeResponseHeaders(withAllow, ctx?.responseHeaders ?? {});

      this.#endSpan(span, response.status, startedAt, error);

      if (deps.logger !== nullLogger || deps.metrics !== undefined) {
        this.#logRequest({
          method,
          path: pathname,
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestId,
          channel: options.channel ?? 'http',
          ...(error instanceof Error
            ? {
                error: error.message,
                // Стек нужен только для 5xx: у штатного 404 он всегда
                // указывает на new App и только шумит в логах.
                ...(response.status >= 500 ? { stack: error.stack ?? null } : {}),
              }
            : { error: String(error) }),
        });
      }

      return response;
    }
  }

  #checkResponse(schema: StandardSchemaV1, result: unknown, path: string): void {
    const deps = this.#deps;
    try {
      const validation = deps.validator.validate(schema, result);

      if (!validation.ok) {
        deps.logger.warn('response.validation', {
          path,
          issues: validation.issues.map((issue) => issue.message).join('; '),
        });
      }
    } catch (error) {
      deps.logger.warn('response.validation.error', {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Промах по методу: 405 + Allow, если путь существует; иначе 404. */
  #missError(pathname: string): HttpError {
    const allowed = this.#deps.router.allowedMethods(pathname);
    // CORS ставит OPTIONS /* — глобальный preflight не должен превращать
    // любой неизвестный путь в «существующий». 405 — только если путь
    // поддерживает хотя бы один содержательный метод.
    const meaningful = allowed.filter((method) => method !== 'OPTIONS');

    return meaningful.length === 0
      ? this.#deps.notFound
      : new MethodNotAllowedError(this.#deps.messages.method_not_allowed, allowed);
  }

  #logRequest(entry: LogEntry): void {
    const deps = this.#deps;
    deps.metrics?.recordRequest(entry.status, entry.durationMs, entry.channel, entry.method);

    if (deps.logger === nullLogger) return;

    const level: LogLevel = entry.status >= 500 ? 'error' : entry.status >= 400 ? 'warn' : 'info';

    deps.logger[level]('request', {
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

  #startSpan(
    method: string,
    path: string,
    requestId: string,
    channel: string,
  ): SpanPort | undefined {
    const tracer = this.#deps.tracer;
    if (tracer === undefined) return undefined;
    try {
      return tracer.startSpan('http.request', {
        'http.method': method,
        'http.route': path,
        'request.id': requestId,
        channel,
      });
    } catch {
      // Ошибка трассировки не должна ломать запрос.
      return undefined;
    }
  }

  #endSpan(span: SpanPort | undefined, status: number, startedAt: number, error?: unknown): void {
    if (span === undefined) return;
    try {
      span.setAttribute('http.status_code', status);
      span.setAttribute('http.duration_ms', Date.now() - startedAt);
      if (status >= 500) {
        span.setAttribute(
          'error',
          error instanceof Error
            ? error.message
            : typeof error === 'string'
              ? error
              : `http_${String(status)}`,
        );
      }
    } catch {
      // Ошибка атрибута не должна мешать закрыть спан.
    }
    try {
      span.end();
    } catch {
      // Трассировка не должна влиять на ответ.
    }
  }
}
