import { describe, expect, it } from 'vitest';
import { describeRateLimitContract } from '@angarika/testing';
import { RedisRateLimit, createRedisRateLimit } from './rate-limit.js';

interface Entry {
  count: number;
  expiresAt: number | null;
}

/** Минимальный Redis с нужными командами и реальным TTL. */
class FakeRedis {
  readonly items = new Map<string, Entry>();

  #entry(key: string): Entry {
    const existing = this.items.get(key);
    if (existing !== undefined && existing.expiresAt !== null && existing.expiresAt <= Date.now()) {
      this.items.delete(key);
    }
    let entry = this.items.get(key);
    if (entry === undefined) {
      entry = { count: 0, expiresAt: null };
      this.items.set(key, entry);
    }
    return entry;
  }

  incrBy(key: string, increment: number): Promise<number> {
    const entry = this.#entry(key);
    entry.count += increment;
    return Promise.resolve(entry.count);
  }

  decrBy(key: string, decrement: number): Promise<number> {
    const entry = this.#entry(key);
    entry.count -= decrement;
    return Promise.resolve(entry.count);
  }

  pExpire(key: string, ms: number): Promise<boolean> {
    this.#entry(key).expiresAt = Date.now() + ms;
    return Promise.resolve(true);
  }

  pTTL(key: string): Promise<number> {
    const entry = this.#entry(key);
    if (entry.expiresAt === null) return Promise.resolve(-1);
    return Promise.resolve(Math.max(0, entry.expiresAt - Date.now()));
  }
}

/** ioredis-подобные имена методов. */
class LowercaseRedis extends FakeRedis {
  incrby(key: string, increment: number): Promise<number> {
    return this.incrBy(key, increment);
  }

  decrby(key: string, decrement: number): Promise<number> {
    return this.decrBy(key, decrement);
  }

  pexpire(key: string, ms: number): Promise<boolean> {
    return this.pExpire(key, ms);
  }

  pttl(key: string): Promise<number> {
    return this.pTTL(key);
  }
}

describeRateLimitContract('RedisRateLimit', {
  create: () => new RedisRateLimit(new FakeRedis()),
});

describe('RedisRateLimit: адаптеры и детали', () => {
  it('принимает ioredis-имена incrby/pexpire/pttl', async () => {
    const limiter = new RedisRateLimit(new LowercaseRedis());
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.consume('key', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('префикс изолирует одинаковые ключи', async () => {
    const redis = new FakeRedis();
    const a = createRedisRateLimit(redis, { prefix: 'a:' });
    const b = createRedisRateLimit(redis, { prefix: 'b:' });

    await a.consume('same', { limit: 1, windowMs: 60_000 });
    await expect(b.consume('same', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('чинит отсутствующий TTL после падения между INCR и PEXPIRE', async () => {
    const redis = new FakeRedis();
    const limiter = new RedisRateLimit(redis);
    await redis.incrBy('angarika:ratelimit:repair', 1);

    const result = await limiter.consume('repair', { limit: 5, windowMs: 60_000 });
    expect(result.allowed).toBe(true);
    expect(result.resetAt).toBeGreaterThan(Date.now());
    await expect(redis.pTTL('angarika:ratelimit:repair')).resolves.toBeGreaterThan(0);
  });

  it('невалидный клиент отклоняется', () => {
    expect(() => new RedisRateLimit({})).toThrow(TypeError);
  });

  it('отказ не увеличивает счётчик: смена limit на том же ключе', async () => {
    const limiter = new RedisRateLimit(new FakeRedis());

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

  it('ошибки клиента пробрасываются', async () => {
    class BrokenRedis extends FakeRedis {
      override incrBy(): Promise<number> {
        return Promise.reject(new Error('redis down'));
      }
    }
    const limiter = new RedisRateLimit(new BrokenRedis());
    await expect(limiter.consume('x', { limit: 1, windowMs: 1000 })).rejects.toThrow('redis down');
  });
});
