import { afterAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import { describeRateLimitContract } from '@angarika/testing';
import {
  RATE_LIMIT_SCRIPT,
  RedisRateLimit,
  createRedisRateLimit,
  type RedisRateLimitClient,
} from './rate-limit.js';

const redis = new Redis();

type CachedEval = (key: string, ...args: (string | number)[]) => Promise<unknown>;

// ioredis-mock компилирует EVAL при каждом вызове; defineCommand кэширует
// скрипт и оставляет тесты с окном 100 мс быстрыми.
redis.defineCommand('angarikaRateLimitEval', {
  numberOfKeys: 1,
  lua: RATE_LIMIT_SCRIPT,
});
const cachedEval = (
  redis as unknown as { angarikaRateLimitEval: CachedEval }
).angarikaRateLimitEval.bind(redis);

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
  eval: (_script: string, ...args: unknown[]) => {
    const key = String(args[1]);
    return cachedEval(key, ...(args.slice(2) as (string | number)[]));
  },
} as RedisRateLimitClient;

const nodeClient = {
  isOpen: true,
  eval: (_script: string, options: unknown) => {
    const parsed = options as { keys: string[]; arguments: string[] };
    const key = parsed.keys[0];
    if (key === undefined) throw new Error('нет ключа');
    return cachedEval(key, ...parsed.arguments);
  },
};

describeRateLimitContract('RedisRateLimit', {
  create: () => new RedisRateLimit(ioClient, { prefix: uniquePrefix() }),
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
    const a = createRedisRateLimit(ioClient, { prefix: `${uniquePrefix()}a:` });
    const b = createRedisRateLimit(ioClient, { prefix: `${uniquePrefix()}b:` });

    await a.consume('same', { limit: 1, windowMs: 60_000 });
    await expect(b.consume('same', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('отказ не увеличивает счётчик: смена limit на том же ключе', async () => {
    const limiter = new RedisRateLimit(ioClient, { prefix: uniquePrefix() });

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

  it('resetAt одинаков внутри окна и меняется после него', async () => {
    const limiter = new RedisRateLimit(ioClient, { prefix: uniquePrefix() });
    const first = await limiter.consume('reset', { limit: 1, windowMs: 100 });
    const denied = await limiter.consume('reset', { limit: 1, windowMs: 100 });

    expect(denied.resetAt).toBe(first.resetAt);

    await new Promise((resolve) => setTimeout(resolve, 130));
    const next = await limiter.consume('reset', { limit: 1, windowMs: 100 });
    expect(next.allowed).toBe(true);
    expect(next.resetAt).toBeGreaterThan(first.resetAt);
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
      eval: (_script: string, options: unknown) => {
        const parsed = options as { keys: string[]; arguments: string[] };
        const key = parsed.keys[0];
        if (key === undefined) throw new Error('нет ключа');
        return cachedEval(key, ...parsed.arguments);
      },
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
