import type { AuthPort } from './auth.js';
import { Context } from './context.js';
import { toRawErrorResponse } from './errors.js';
import type { HttpError } from './errors.js';
import type { RawResponse, RequestLike } from './http.js';
import { nullLogger, type LoggerPort, type LogLevel } from './logger.js';
import type { Messages } from './messages.js';
import type { RequestMetricsPort } from './metrics.js';
import { runMiddleware, type Middleware } from './middleware.js';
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
import type { UpgradeDecision } from './ws.js';
import { upgradeWebSocket } from './ws-upgrade.js';

export interface RequestPipelineDeps {
  readonly router: Router;
  readonly middlewares: Middleware[];
  readonly validator: ValidatorPort;
  readonly auth: AuthPort | undefined;
  readonly messages: Messages;
  readonly notFound: HttpError;
  readonly rawBodyHandlers: WeakSet<Handler>;
  readonly logger: LoggerPort;
  readonly metrics: RequestMetricsPort | undefined;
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
    const match = deps.router.match(request.method, pathname);
    const ctx = new Context(request, match?.params ?? {}, requestId, deps.messages, deps.auth);
    const method = request.method;

    try {
      let result: unknown = NOT_HANDLED;

      const execute = async (): Promise<void> => {
        if (
          method !== 'GET' &&
          method !== 'HEAD' &&
          !(match !== null && deps.rawBodyHandlers.has(match.handler))
        ) {
          await ctx.parseBody();
        }

        if (!match) {
          throw deps.notFound;
        }

        if (match.guards !== undefined) {
          for (const guard of match.guards) guard.check(ctx);
        }

        if (match.schemas !== undefined) {
          validateSchemas(ctx, match.schemas, deps.validator, deps.messages);
        }

        result = await match.handler(ctx);
      };

      if (deps.middlewares.length === 0) {
        await execute();
      } else {
        await runMiddleware(ctx, deps.middlewares, execute, deps.messages);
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
        ctx.responseHeaders,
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

      return response;
    } catch (error) {
      const response = mergeResponseHeaders(
        toRawErrorResponse(error, requestId, deps.messages),
        ctx.responseHeaders,
      );

      if (deps.logger !== nullLogger || deps.metrics !== undefined) {
        this.#logRequest({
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
}
