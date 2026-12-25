import type { RateLimitOptions, RateLimitPort, RateLimitResult } from '@angarika/core';

/**
 * Клиент Redis в форме node-redis (`incrBy/pExpire/pTTL`) или ioredis
 * (`incrby/pexpire/pttl`). Адаптер не тянет ни один драйвер в зависимости.
 */
export interface RedisRateLimitClient {
  readonly incrBy?: (key: string, increment: number) => Promise<number>;
  readonly incrby?: (key: string, increment: number) => Promise<number>;
  readonly decrBy?: (key: string, decrement: number) => Promise<number>;
  readonly decrby?: (key: string, decrement: number) => Promise<number>;
  readonly pExpire?: (key: string, ms: number) => Promise<boolean | number>;
  readonly pexpire?: (key: string, ms: number) => Promise<boolean | number>;
  readonly pTTL?: (key: string) => Promise<number>;
  readonly pttl?: (key: string) => Promise<number>;
}

export interface RedisRateLimitOptions {
  /** Префикс ключей; по умолчанию `angarika:ratelimit:`. */
  prefix?: string;
  /** Источник времени для детерминированных тестов. */
  now?: () => number;
}

interface Commands {
  incr: (key: string, increment: number) => Promise<number>;
  decr: (key: string, decrement: number) => Promise<number>;
  expire: (key: string, ms: number) => Promise<unknown>;
  ttl: (key: string) => Promise<number>;
}

const DEFAULT_PREFIX = 'angarika:ratelimit:';

function resolveCommands(client: RedisRateLimitClient): Commands {
  const incr = client.incrBy ?? client.incrby;
  const decr = client.decrBy ?? client.decrby;
  const expire = client.pExpire ?? client.pexpire;
  const ttl = client.pTTL ?? client.pttl;

  if (incr === undefined || decr === undefined || expire === undefined || ttl === undefined) {
    throw new TypeError(
      'RedisRateLimit: клиент должен поддерживать incrBy/incrby, decrBy/decrby, pExpire/pexpire и pTTL/pttl',
    );
  }

  return {
    incr: incr.bind(client),
    decr: decr.bind(client),
    expire: expire.bind(client),
    ttl: ttl.bind(client),
  };
}

/**
 * Fixed-window rate limit в Redis.
 *
 * `INCR`/`DECR` атомарны. `PEXPIRE` ставится только на первом запросе окна;
 * если процесс упал между `INCR` и `PEXPIRE`, следующий запрос увидит
 * `PTTL = -1` и поставит TTL сам. Отказ компенсируется `DECR`, поэтому
 * счётчик и семантика совпадают с MemoryRateLimit.
 *
 * Отказ не сбрасывает окно: счётчик продолжает расти до истечения TTL, а
 * `resetAt` остаётся временем конца окна.
 */
export class RedisRateLimit implements RateLimitPort {
  readonly #commands: Commands;
  readonly #prefix: string;
  readonly #now: () => number;

  constructor(client: RedisRateLimitClient, options: RedisRateLimitOptions = {}) {
    const prefix = options.prefix ?? DEFAULT_PREFIX;
    if (typeof prefix !== 'string') {
      throw new TypeError('RedisRateLimit: prefix должен быть строкой');
    }
    this.#commands = resolveCommands(client);
    this.#prefix = prefix;
    this.#now = options.now ?? Date.now;
  }

  async consume(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    if (key === '') throw new RangeError('RateLimit: key не должен быть пустым');
    if (!Number.isInteger(options.limit) || options.limit <= 0) {
      throw new RangeError('RateLimit: limit должен быть положительным целым');
    }
    if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
      throw new RangeError('RateLimit: windowMs должен быть > 0');
    }

    const redisKey = `${this.#prefix}${key}`;
    const windowMs = Math.max(1, Math.ceil(options.windowMs));
    const count = await this.#commands.incr(redisKey, 1);

    if (count === 1) await this.#commands.expire(redisKey, windowMs);

    let ttl = await this.#commands.ttl(redisKey);
    if (!Number.isFinite(ttl) || ttl < 0) {
      await this.#commands.expire(redisKey, windowMs);
      ttl = windowMs;
    }

    const resetAt = this.#now() + ttl;
    if (count > options.limit) {
      // Вернуть счётчик: контракт требует, чтобы отказ не увеличивал окно.
      await this.#commands.decr(redisKey, 1);
      return { allowed: false, remaining: 0, resetAt };
    }

    return { allowed: true, remaining: options.limit - count, resetAt };
  }
}

export function createRedisRateLimit(
  client: RedisRateLimitClient,
  options: RedisRateLimitOptions = {},
): RedisRateLimit {
  return new RedisRateLimit(client, options);
}
