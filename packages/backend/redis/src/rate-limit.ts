import type { RateLimitOptions, RateLimitPort, RateLimitResult } from '@angarika/core';
import {
  resolveEvalStyle,
  runEvalScript,
  type RedisEvalClient,
  type RedisEvalStyle,
} from './client.js';

/**
 * Клиент с `eval`. node-redis и ioredis вызывают EVAL по-разному; адаптер
 * определяет стиль и передаёт аргументы в нужной форме.
 */
export type RedisRateLimitClient = RedisEvalClient;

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

/**
 * Чтение окна без инкремента. Истёкшее окно считается чистым и не создаёт
 * ключ: «проверка» не должна продлевать TTL или наполнять Redis.
 */
export const RATE_LIMIT_PEEK_SCRIPT = `
local time = redis.call('TIME')
local now = tonumber(time[1] .. string.format('%03d', math.floor(tonumber(time[2]) / 1000)))
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])

local values = redis.call('HMGET', KEYS[1], 'count', 'reset')
local count = tonumber(values[1]) or 0
local reset = tonumber(values[2])

if reset == nil or now >= reset then
  return {1, limit, now + window}
end

if count >= limit then
  return {0, 0, reset}
end
return {1, limit - count, reset}
`;

/** Сброс окна (например, после успешного входа). */
export const RATE_LIMIT_RESET_SCRIPT = `redis.call('DEL', KEYS[1]) return 1`;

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
    this.#client = client;
    this.#prefix = prefix;
    this.#style = resolveEvalStyle(client, options.evalStyle);
  }

  async consume(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    validateKeyAndOptions(key, options);

    const windowMs = Math.max(1, Math.ceil(options.windowMs));
    const raw = await runEvalScript(
      this.#client,
      RATE_LIMIT_SCRIPT,
      [`${this.#prefix}${key}`],
      [windowMs, options.limit],
      this.#style,
    );

    return parseResult(raw, 'consume');
  }

  async peek(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    validateKeyAndOptions(key, options);
    const windowMs = Math.max(1, Math.ceil(options.windowMs));
    const raw = await runEvalScript(
      this.#client,
      RATE_LIMIT_PEEK_SCRIPT,
      [`${this.#prefix}${key}`],
      [windowMs, options.limit],
      this.#style,
    );
    return parseResult(raw, 'peek');
  }

  async reset(key: string): Promise<void> {
    if (key === '') throw new RangeError('RateLimit: key не должен быть пустым');
    await runEvalScript(
      this.#client,
      RATE_LIMIT_RESET_SCRIPT,
      [`${this.#prefix}${key}`],
      [],
      this.#style,
    );
  }
}

export function createRedisRateLimit(
  client: RedisRateLimitClient,
  options: RedisRateLimitOptions = {},
): RedisRateLimit {
  return new RedisRateLimit(client, options);
}

function validateKeyAndOptions(key: string, options: RateLimitOptions): void {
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
}

function parseResult(raw: unknown, operation: 'consume' | 'peek'): RateLimitResult {
  if (!Array.isArray(raw) || raw.length < 3) {
    throw new TypeError(`RedisRateLimit: ${operation} вернул неожиданный результат`);
  }
  const allowed = Number(raw[0]);
  const remaining = Number(raw[1]);
  const resetAt = Number(raw[2]);
  if (
    !Number.isSafeInteger(allowed) ||
    !Number.isSafeInteger(remaining) ||
    !Number.isSafeInteger(resetAt)
  ) {
    throw new TypeError(`RedisRateLimit: ${operation} вернул нечисловые поля`);
  }
  return { allowed: allowed === 1, remaining, resetAt };
}
