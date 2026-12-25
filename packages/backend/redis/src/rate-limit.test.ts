import { afterAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import { describeRateLimitContract } from '@angarika/testing';
import { RedisRateLimit, createRedisRateLimit } from './rate-limit.js';

const redis = new Redis();

afterAll(() => {
  redis.disconnect();
});

// ioredis-mock разделяет данные между экземплярами; у каждого теста свой
// префикс, иначе ключ 'reset' из одного теста влияет на другой.
let prefixSequence = 0;
function uniquePrefix(): string {
  prefixSequence += 1;
  return `test-${String(prefixSequence)}:`;
}

describeRateLimitContract('RedisRateLimit', {
  create: () => new RedisRateLimit(redis, { prefix: uniquePrefix() }),
});

interface NodeStyleOptions {
  keys: string[];
  arguments: string[];
}

describe('RedisRateLimit: адаптеры и детали', () => {
  it('принимает node-redis-форму eval(script, { keys, arguments })', async () => {
    const nodeStyle = {
      eval: (script: string, options: unknown): Promise<unknown> => {
        const parsed = options as NodeStyleOptions;
        return redis.eval(script, 1, parsed.keys[0], ...parsed.arguments);
      },
    };
    const limiter = createRedisRateLimit(nodeStyle, { prefix: uniquePrefix() });

    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('префикс изолирует одинаковые ключи', async () => {
    const a = createRedisRateLimit(redis, { prefix: `${uniquePrefix()}a:` });
    const b = createRedisRateLimit(redis, { prefix: `${uniquePrefix()}b:` });

    await a.consume('same', { limit: 1, windowMs: 60_000 });
    await expect(b.consume('same', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('отказ не увеличивает счётчик: смена limit на том же ключе', async () => {
    const limiter = new RedisRateLimit(redis, { prefix: uniquePrefix() });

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
    const limiter = new RedisRateLimit(redis, { prefix: uniquePrefix() });
    const first = await limiter.consume('reset', { limit: 1, windowMs: 100 });
    const denied = await limiter.consume('reset', { limit: 1, windowMs: 100 });

    expect(denied.resetAt).toBe(first.resetAt);

    await new Promise((resolve) => setTimeout(resolve, 130));
    const next = await limiter.consume('reset', { limit: 1, windowMs: 100 });
    expect(next.allowed).toBe(true);
    expect(next.resetAt).toBeGreaterThan(first.resetAt);
  });

  it('невалидный клиент и результат EVAL отклоняются', async () => {
    expect(() => new RedisRateLimit({} as never)).toThrow(TypeError);

    const broken = { eval: () => Promise.resolve('nope') };
    const limiter = new RedisRateLimit(broken);
    await expect(limiter.consume('x', { limit: 1, windowMs: 1000 })).rejects.toThrow(TypeError);
  });

  it('ошибки клиента пробрасываются', async () => {
    const broken = { eval: () => Promise.reject(new Error('redis down')) };
    const limiter = new RedisRateLimit(broken);
    await expect(limiter.consume('x', { limit: 1, windowMs: 1000 })).rejects.toThrow('redis down');
  });
});
