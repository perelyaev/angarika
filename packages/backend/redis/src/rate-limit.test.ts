import { afterAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import { describeRateLimitContract } from '@angarika/testing';
import {
  RATE_LIMIT_PEEK_SCRIPT,
  RATE_LIMIT_RESET_SCRIPT,
  RATE_LIMIT_SCRIPT,
  RedisRateLimit,
  createRedisRateLimit,
  type RedisRateLimitClient,
} from './rate-limit.js';

/**
 * Детерминированная реализация окна для контракта: у ioredis-mock `TIME`
 * смешивает `Date.now()` и `hrtime`, поэтому 100-мс окно может «прыгать».
 * Сам Lua-скрипт проверяется отдельно на ioredis-mock.
 */
class FakeWindowRedis {
  readonly windows = new Map<string, { count: number; reset: number }>();

  eval = (...args: unknown[]): Promise<unknown> => this.handle(...args);

  handle(...args: unknown[]): Promise<unknown> {
    const script = typeof args[0] === 'string' ? args[0] : '';
    const call = args.slice(1);
    let key: string;
    let windowMs: number;
    let limit: number;

    if (typeof call[0] === 'object' && call[0] !== null) {
      const options = call[0] as { keys: string[]; arguments: string[] };
      const first = options.keys[0];
      if (first === undefined) throw new Error('нет ключа');
      key = first;
      windowMs = Number(options.arguments[0]);
      limit = Number(options.arguments[1]);
    } else {
      key = String(call[1]);
      windowMs = Number(call[2]);
      limit = Number(call[3]);
    }

    const now = Date.now();
    if (script === RATE_LIMIT_RESET_SCRIPT) {
      this.windows.delete(key);
      return Promise.resolve(1);
    }
    let bucket = this.windows.get(key);
    if (script === RATE_LIMIT_PEEK_SCRIPT) {
      if (bucket === undefined || now >= bucket.reset) {
        return Promise.resolve([1, limit, now + windowMs]);
      }
      return bucket.count >= limit
        ? Promise.resolve([0, 0, bucket.reset])
        : Promise.resolve([1, limit - bucket.count, bucket.reset]);
    }
    if (bucket === undefined || now >= bucket.reset) {
      bucket = { count: 0, reset: now + windowMs };
      this.windows.set(key, bucket);
    }
    if (bucket.count >= limit) return Promise.resolve([0, 0, bucket.reset]);

    bucket.count += 1;
    return Promise.resolve([1, limit - bucket.count, bucket.reset]);
  }
}

const fakeRedis = new FakeWindowRedis();
const fake = fakeRedis as unknown as RedisRateLimitClient;

const redis = new Redis();

type CachedEval = (key: string, ...args: (string | number)[]) => Promise<unknown>;

// ioredis-mock компилирует EVAL при каждом вызове; defineCommand кэширует
// скрипт, поэтому интеграционный тест остаётся быстрым.
redis.defineCommand('angarikaRateLimitEval', {
  numberOfKeys: 1,
  lua: RATE_LIMIT_SCRIPT,
});
redis.defineCommand('angarikaRateLimitPeek', {
  numberOfKeys: 1,
  lua: RATE_LIMIT_PEEK_SCRIPT,
});
redis.defineCommand('angarikaRateLimitReset', {
  numberOfKeys: 1,
  lua: RATE_LIMIT_RESET_SCRIPT,
});
const cachedEval = (
  redis as unknown as { angarikaRateLimitEval: CachedEval }
).angarikaRateLimitEval.bind(redis);
const cachedPeek = (
  redis as unknown as { angarikaRateLimitPeek: CachedEval }
).angarikaRateLimitPeek.bind(redis);
const cachedReset = (
  redis as unknown as { angarikaRateLimitReset: CachedEval }
).angarikaRateLimitReset.bind(redis);

afterAll(() => {
  redis.disconnect();
});

let prefixSequence = 0;
function uniquePrefix(): string {
  prefixSequence += 1;
  return `test-${String(prefixSequence)}:`;
}

const ioClient = {
  status: 'ready',
  eval: (script: string, ...args: unknown[]) => {
    const key = String(args[1]);
    if (script === RATE_LIMIT_PEEK_SCRIPT) {
      return cachedPeek(key, ...(args.slice(2) as (string | number)[]));
    }
    if (script === RATE_LIMIT_RESET_SCRIPT) return cachedReset(key);
    return cachedEval(key, ...(args.slice(2) as (string | number)[]));
  },
} as RedisRateLimitClient;

const nodeClient = {
  isOpen: true,
  eval: (_script: string, options: unknown) => {
    const parsed = options as { keys: string[]; arguments: string[] };
    const key = parsed.keys[0];
    if (key === undefined) throw new Error('нет ключа');
    return fakeRedis.eval('', options);
  },
};

describeRateLimitContract('RedisRateLimit', {
  create: () => new RedisRateLimit(fake, { prefix: uniquePrefix() }),
});

describe('RedisRateLimit: реальный Lua на ioredis-mock', () => {
  it('Lua-скрипт пропускает limit и отклоняет следующий запрос', async () => {
    const limiter = new RedisRateLimit(ioClient, { prefix: uniquePrefix() });
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('Lua-peek читает окно без инкремента, reset его удаляет', async () => {
    const limiter = new RedisRateLimit(ioClient, { prefix: uniquePrefix() });
    await limiter.consume('peek-key', { limit: 2, windowMs: 60_000 });

    const first = await limiter.peek('peek-key', { limit: 2, windowMs: 60_000 });
    expect(first).toMatchObject({ allowed: true, remaining: 1 });
    // Повторный peek не меняет счётчик: следующий consume даёт remaining 0.
    await limiter.peek('peek-key', { limit: 2, windowMs: 60_000 });
    await expect(
      limiter.consume('peek-key', { limit: 2, windowMs: 60_000 }),
    ).resolves.toMatchObject({ allowed: true, remaining: 0 });
    await expect(limiter.peek('peek-key', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });

    await limiter.reset('peek-key');
    await expect(limiter.peek('peek-key', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 2,
    });
  });

  it('Lua-peek не создаёт ключ и не продлевает TTL, reset удаляет hash', async () => {
    const prefix = uniquePrefix();
    const limiter = new RedisRateLimit(ioClient, { prefix });
    const storageKey = `${prefix}ttl-key`;
    // ioredis-mock не отдаёт типы команд через `Redis`; для проверки
    // побочных эффектов нужны только EXISTS и PTTL.
    const raw = redis as unknown as {
      exists(key: string): Promise<number>;
      pttl(key: string): Promise<number>;
    };

    expect(await raw.exists(storageKey)).toBe(0);
    await limiter.peek('ttl-key', { limit: 2, windowMs: 60_000 });
    expect(await raw.exists(storageKey)).toBe(0);

    await limiter.consume('ttl-key', { limit: 2, windowMs: 60_000 });
    expect(await raw.exists(storageKey)).toBe(1);
    const ttlBefore = await raw.pttl(storageKey);
    expect(ttlBefore).toBeGreaterThan(0);

    await new Promise((resolve) => setTimeout(resolve, 25));
    await limiter.peek('ttl-key', { limit: 2, windowMs: 60_000 });
    const ttlAfter = await raw.pttl(storageKey);
    // TTL только уменьшился: peek не продлевает окно.
    expect(ttlAfter).toBeLessThanOrEqual(ttlBefore);

    await limiter.reset('ttl-key');
    expect(await raw.exists(storageKey)).toBe(0);
  });

  it('20 параллельных consume при limit=5 дают ровно 5 allowed', async () => {
    const limiter = new RedisRateLimit(ioClient, { prefix: uniquePrefix() });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => limiter.consume('parallel', { limit: 5, windowMs: 60_000 })),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(5);
  });
});

describe('RedisRateLimit: адаптеры и детали', () => {
  it('принимает node-redis-форму eval(script, { keys, arguments })', async () => {
    const limiter = createRedisRateLimit(nodeClient, { prefix: uniquePrefix() });

    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('префикс изолирует одинаковые ключи', async () => {
    const a = createRedisRateLimit(fake, { prefix: `${uniquePrefix()}a:` });
    const b = createRedisRateLimit(fake, { prefix: `${uniquePrefix()}b:` });

    await a.consume('same', { limit: 1, windowMs: 60_000 });
    await expect(b.consume('same', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('отказ не увеличивает счётчик: смена limit на том же ключе', async () => {
    const limiter = new RedisRateLimit(fake, { prefix: uniquePrefix() });

    for (let index = 0; index < 5; index += 1) {
      await expect(
        limiter.consume('limit-change', { limit: 5, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: true });
    }
    await expect(
      limiter.consume('limit-change', { limit: 5, windowMs: 60_000 }),
    ).resolves.toMatchObject({ allowed: false });
    await expect(
      limiter.consume('limit-change', { limit: 6, windowMs: 60_000 }),
    ).resolves.toMatchObject({ allowed: true, remaining: 0 });
  });

  it('resetAt стабилен внутри окна, после окна снова allowed', async () => {
    const limiter = new RedisRateLimit(fake, { prefix: uniquePrefix() });
    const first = await limiter.consume('reset', { limit: 1, windowMs: 100 });
    const denied = await limiter.consume('reset', { limit: 1, windowMs: 100 });

    expect(denied.resetAt).toBe(first.resetAt);

    await new Promise((resolve) => setTimeout(resolve, 130));
    await expect(limiter.consume('reset', { limit: 1, windowMs: 100 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('невалидный клиент, результат EVAL и слишком большие числа отклоняются', async () => {
    expect(() => new RedisRateLimit({} as never)).toThrow(TypeError);

    const broken = { eval: () => Promise.resolve('nope') };
    const limiter = new RedisRateLimit(broken);
    await expect(limiter.consume('x', { limit: 1, windowMs: 1000 })).rejects.toThrow(TypeError);

    await expect(limiter.consume('x', { limit: 1e21, windowMs: 1000 })).rejects.toThrow(RangeError);
    await expect(
      limiter.consume('x', { limit: 1, windowMs: Number.MAX_SAFE_INTEGER }),
    ).rejects.toThrow(RangeError);
  });

  it('ошибки клиента пробрасываются без retry в другой форме', async () => {
    let calls = 0;
    const broken = {
      status: 'ready',
      eval: () => {
        calls += 1;
        return Promise.reject(new Error('redis down'));
      },
    };
    const limiter = new RedisRateLimit(broken);
    await expect(limiter.consume('x', { limit: 1, windowMs: 1000 })).rejects.toThrow('redis down');
    expect(calls).toBe(1);
  });

  it('ровно один EVAL на consume', async () => {
    let calls = 0;
    const client = {
      status: 'ready',
      eval: () => {
        calls += 1;
        return Promise.resolve([1, 0, Date.now() + 1000]);
      },
    };
    const limiter = createRedisRateLimit(client);

    await expect(limiter.consume('one', { limit: 1, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
    });
    expect(calls).toBe(1);
  });

  it('явный evalStyle переопределяет автоопределение', async () => {
    const nodeOnly = {
      eval: (_script: string, options: unknown) => fakeRedis.eval('', options),
    };
    const limiter = createRedisRateLimit(nodeOnly, {
      prefix: uniquePrefix(),
      evalStyle: 'node-redis',
    });
    await expect(limiter.consume('style', { limit: 1, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('неизвестный evalStyle отклоняется', () => {
    expect(() => createRedisRateLimit(ioClient, { evalStyle: 'other' as never })).toThrow(
      RangeError,
    );
  });
});
