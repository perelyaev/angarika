import {
  HttpError,
  type Context,
  type Middleware,
  type RateLimitPort,
} from '@angarika/backend-core';

export interface RateLimitMiddlewareOptions {
  limit: number;
  windowMs: number;
  /** По умолчанию — ctx.ip; без IP все запросы попадут в один bucket. */
  key?: (ctx: Context) => string;
  /** Применять только к части запросов (например, только POST /contact). */
  when?: (ctx: Context) => boolean;
}

/** Middleware: отказ — 429, не молчаливый пропуск. */
export function rateLimit(port: RateLimitPort, options: RateLimitMiddlewareOptions): Middleware {
  return async (ctx, next) => {
    if (options.when !== undefined && !options.when(ctx)) {
      await next();
      return;
    }

    const key = options.key?.(ctx) ?? ctx.ip ?? 'unknown';
    const result = await port.consume(key, {
      limit: options.limit,
      windowMs: options.windowMs,
    });

    if (!result.allowed) {
      throw new HttpError(429, 'Too many requests', {
        code: 'too_many_requests',
        details: {
          retryAfterSeconds: Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000)),
        },
      });
    }

    await next();
  };
}
