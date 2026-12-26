/**
 * Общий EVAL-клиент для Redis-адаптеров Angarika.
 *
 * node-redis v4 и ioredis вызывают EVAL по-разному; адаптеры принимают одну
 * структурную форму и сами выбирают стиль вызова.
 */
export type RedisEvalClient =
  | {
      eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    }
  | {
      eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    };

export type RedisEvalStyle = 'ioredis' | 'node-redis';

export function detectEvalStyle(client: RedisEvalClient): RedisEvalStyle {
  const shape = client as { status?: unknown; isOpen?: unknown; isReady?: unknown };
  if (typeof shape.status === 'string') return 'ioredis';
  if (typeof shape.isOpen === 'boolean' || typeof shape.isReady === 'boolean') return 'node-redis';
  return 'ioredis';
}

export function resolveEvalStyle(
  client: RedisEvalClient,
  explicit: RedisEvalStyle | undefined,
): RedisEvalStyle {
  const requested = explicit as unknown as string | undefined;
  if (requested !== undefined && requested !== 'ioredis' && requested !== 'node-redis') {
    throw new RangeError('Redis: evalStyle должен быть ioredis или node-redis');
  }
  return explicit ?? detectEvalStyle(client);
}

/** Один EVAL в нужной клиенту форме; ошибки не ретраятся. */
export function runEvalScript(
  client: RedisEvalClient,
  script: string,
  keys: readonly string[],
  args: readonly (string | number)[],
  style: RedisEvalStyle,
): Promise<unknown> {
  const run = (
    client.eval as unknown as (script: string, ...values: unknown[]) => Promise<unknown>
  ).bind(client);
  const stringArgs = args.map(String);

  if (style === 'ioredis') {
    return run(script, keys.length, ...keys, ...stringArgs);
  }
  return run(script, { keys: [...keys], arguments: stringArgs });
}
