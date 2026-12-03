import type { Context } from './context.js';
import { HttpError } from './errors.js';
import { defaultMessages, type Messages } from './messages.js';

export type Next = () => Promise<void>;
export type Middleware = (ctx: Context, next: Next) => Promise<void> | void;

/**
 * Результат цепочки: дошла ли она до финального хендлера.
 *
 * Объект, а не boolean: TypeScript сузил бы `let handled = false`, который
 * меняется внутри замыкания, до литерала false и ругался бы на проверку.
 */
export interface MiddlewareResult {
  reached: boolean;
}

/**
 * Запускает цепочку middleware и затем handler.
 * next() можно вызвать только один раз; повторный вызов — ошибка.
 */
export async function runMiddleware(
  ctx: Context,
  middlewares: Middleware[],
  handler: () => Promise<void>,
  messages: Messages = defaultMessages,
): Promise<MiddlewareResult> {
  let index = -1;
  let reached = false;

  async function dispatch(current: number): Promise<void> {
    if (current <= index) {
      throw new HttpError(500, messages.middleware_error, { code: 'middleware_error' });
    }

    index = current;
    const middleware = middlewares[current];

    if (!middleware) {
      await handler();
      reached = true;
      return;
    }

    await middleware(ctx, () => dispatch(current + 1));
  }

  await dispatch(0);
  return { reached };
}
