import type { Context } from '../context.js';
import { HttpError } from '../errors.js';
import type { Middleware } from '../middleware.js';
import type { RateLimitPort } from '../ports.js';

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

    const rawKey = options.key?.(ctx) ?? ctx.ip ?? 'unknown';
    // Пустой ключ не должен превращаться в 500 от RangeError.
    const key = rawKey === '' ? 'unknown' : rawKey;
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
