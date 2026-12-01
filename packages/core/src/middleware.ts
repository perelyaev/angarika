import type { Context } from './context.js';
import { HttpError } from './errors.js';

export type Next = () => Promise<void>;
export type Middleware = (ctx: Context, next: Next) => Promise<void> | void;

/**
 * Запускает цепочку middleware и затем handler.
 * next() можно вызвать только один раз; повторный вызов — ошибка.
 */
export async function runMiddleware(
  ctx: Context,
  middlewares: Middleware[],
  handler: () => Promise<void>,
): Promise<void> {
  let index = -1;

  async function dispatch(current: number): Promise<void> {
    if (current <= index) {
      throw new HttpError(500, 'next() вызван дважды', { code: 'middleware_error' });
    }

    index = current;
    const middleware = middlewares[current];

    if (!middleware) {
      await handler();
      return;
    }

    await middleware(ctx, () => dispatch(current + 1));
  }

  await dispatch(0);
}
