import type { RateLimitOptions, RateLimitPort, RateLimitResult } from '@angarika/core';

/**
 * Клиент с `eval`. node-redis и ioredis вызывают EVAL по-разному; адаптер
 * определяет стиль и передаёт аргументы в нужной форме.
 */
export type RedisRateLimitClient =
  | {
      eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
    }
  | {
      eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
    };

export type RedisEvalStyle = 'ioredis' | 'node-redis';

export interface RedisRateLimitOptions {
  /** Префикс ключей; по умолчанию `angarika:ratelimit:`. */
  prefix?: string;
  /** Форма EVAL; по умолчанию определяется по клиенту (ioredis/node-redis). */
  evalStyle?: RedisEvalStyle;
}

const DEFAULT_PREFIX = 'angarika:ratelimit:';

/**
 * Одно окно = Redis hash `{ count, reset }`. Скрипт атомарен: проверка лимита,
 * инкремент и `PEXPIRE` не видны другим клиентам по отдельности. Отказ не
 * меняет hash, поэтому счётчик и `resetAt` совпадают с MemoryRateLimit.
 *
 * `reset` — абсолютное время из `TIME` Redis, а не локальные часы: у всех
 * процессов одинаковый `resetAt`, нет джиттера от сети.
 */
export const RATE_LIMIT_SCRIPT = `
local time = redis.call('TIME')
-- Собираем миллисекунды строкой: некоторые Lua-VM переполняют 32-битное
-- умножение time[1] * 1000.
local now = tonumber(time[1] .. string.format('%03d', math.floor(tonumber(time[2]) / 1000)))
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])

local values = redis.call('HMGET', KEYS[1], 'count', 'reset')
local count = tonumber(values[1]) or 0
local reset = tonumber(values[2])
local fresh = reset == nil or now >= reset

if fresh then
  count = 0
  reset = now + window
end

if count >= limit then
  return {0, 0, reset}
end

count = count + 1
redis.call('HSET', KEYS[1], 'count', count, 'reset', reset)
if fresh then
  -- Относительный TTL: реальный Redis принимает большие PEXPIREAT, но
  -- некоторые Lua-VM теряют точность на больших числах.
  redis.call('PEXPIRE', KEYS[1], window)
end
return {1, limit - count, reset}
`;

function detectStyle(client: RedisRateLimitClient): RedisEvalStyle {
  const shape = client as { status?: unknown; isOpen?: unknown; isReady?: unknown };
  if (typeof shape.status === 'string') return 'ioredis';
  if (typeof shape.isOpen === 'boolean' || typeof shape.isReady === 'boolean') return 'node-redis';
  return 'ioredis';
}

async function evalScript(
  client: RedisRateLimitClient,
  key: string,
  windowMs: number,
  limit: number,
  style: RedisEvalStyle,
): Promise<unknown> {
  const run = (
    client.eval as unknown as (script: string, ...args: unknown[]) => Promise<unknown>
  ).bind(client);
  if (style === 'ioredis') {
    return run(RATE_LIMIT_SCRIPT, 1, key, String(windowMs), String(limit));
  }
  return run(RATE_LIMIT_SCRIPT, {
    keys: [key],
    arguments: [String(windowMs), String(limit)],
  });
}

/**
 * Fixed-window rate limit в Redis.
 *
 * Один `EVAL` на запрос; отдельного `INCR`/`PEXPIRE`/`PTTL` нет. Окно живёт
 * до `reset`; при отказе hash не меняется.
 */
export class RedisRateLimit implements RateLimitPort {
  readonly #client: RedisRateLimitClient;
  readonly #prefix: string;
  readonly #style: RedisEvalStyle;

  constructor(client: RedisRateLimitClient, options: RedisRateLimitOptions = {}) {
    if (typeof client.eval !== 'function') {
      throw new TypeError('RedisRateLimit: клиент должен поддерживать eval');
    }
    const prefix = options.prefix ?? DEFAULT_PREFIX;
    if (typeof prefix !== 'string') {
      throw new TypeError('RedisRateLimit: prefix должен быть строкой');
    }
    const requestedStyle = options.evalStyle as unknown as string | undefined;
    if (
      requestedStyle !== undefined &&
      requestedStyle !== 'ioredis' &&
      requestedStyle !== 'node-redis'
    ) {
      throw new RangeError('RedisRateLimit: evalStyle должен быть ioredis или node-redis');
    }
    this.#client = client;
    this.#prefix = prefix;
    this.#style = options.evalStyle ?? detectStyle(client);
  }

  async consume(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    if (key === '') throw new RangeError('RateLimit: key не должен быть пустым');
    if (!Number.isSafeInteger(options.limit) || options.limit <= 0) {
      throw new RangeError('RateLimit: limit должен быть положительным целым');
    }
    if (
      !Number.isFinite(options.windowMs) ||
      options.windowMs <= 0 ||
      !Number.isSafeInteger(Math.ceil(options.windowMs)) ||
      !Number.isSafeInteger(Date.now() + Math.ceil(options.windowMs))
    ) {
      throw new RangeError('RateLimit: windowMs должен быть > 0');
    }

    const windowMs = Math.max(1, Math.ceil(options.windowMs));
    const raw = await evalScript(
      this.#client,
      `${this.#prefix}${key}`,
      windowMs,
      options.limit,
      this.#style,
    );

    if (!Array.isArray(raw) || raw.length < 3) {
      throw new TypeError('RedisRateLimit: EVAL вернул неожиданный результат');
    }
    const allowed = Number(raw[0]);
    const remaining = Number(raw[1]);
    const resetAt = Number(raw[2]);

    if (
      !Number.isSafeInteger(allowed) ||
      !Number.isSafeInteger(remaining) ||
      !Number.isSafeInteger(resetAt)
    ) {
      throw new TypeError('RedisRateLimit: EVAL вернул нечисловые поля');
    }

    return { allowed: allowed === 1, remaining, resetAt };
  }
}

export function createRedisRateLimit(
  client: RedisRateLimitClient,
  options: RedisRateLimitOptions = {},
): RedisRateLimit {
  return new RedisRateLimit(client, options);
}
