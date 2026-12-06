import type { RateLimitOptions, RateLimitPort, RateLimitResult } from '@angarika/backend-core';

export interface MemoryRateLimitOptions {
  /** Частота sweep просроченных ключей (в consume). */
  sweepEvery?: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const DEFAULT_SWEEP_EVERY = 1000;

/** Fixed-window rate limit в памяти процесса. */
export class MemoryRateLimit implements RateLimitPort {
  readonly #buckets = new Map<string, Bucket>();
  readonly #sweepEvery: number;
  readonly #now: () => number;
  #calls = 0;

  constructor(options: MemoryRateLimitOptions = {}) {
    const sweepEvery = options.sweepEvery ?? DEFAULT_SWEEP_EVERY;

    if (!Number.isInteger(sweepEvery) || sweepEvery <= 0) {
      throw new RangeError('RateLimit: sweepEvery должен быть положительным целым');
    }

    this.#sweepEvery = sweepEvery;
    this.#now = options.now ?? Date.now;
  }

  consume(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    if (key === '') return Promise.reject(new RangeError('RateLimit: key не должен быть пустым'));
    if (!Number.isInteger(options.limit) || options.limit <= 0) {
      return Promise.reject(new RangeError('RateLimit: limit должен быть положительным целым'));
    }
    if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
      return Promise.reject(new RangeError('RateLimit: windowMs должен быть > 0'));
    }

    const now = this.#now();
    let bucket = this.#buckets.get(key);

    if (bucket === undefined || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      this.#buckets.set(key, bucket);
    }

    this.#calls += 1;
    if (this.#calls >= this.#sweepEvery) {
      this.#calls = 0;
      this.#sweep(now);
    }

    if (bucket.count >= options.limit) {
      return Promise.resolve({ allowed: false, remaining: 0, resetAt: bucket.resetAt });
    }

    bucket.count += 1;

    return Promise.resolve({
      allowed: true,
      remaining: options.limit - bucket.count,
      resetAt: bucket.resetAt,
    });
  }

  /** Удалить просроченные окна; возвращает число удалённых. */
  sweep(): number {
    return this.#sweep(this.#now());
  }

  #sweep(now: number): number {
    let removed = 0;

    for (const [key, bucket] of this.#buckets) {
      if (now >= bucket.resetAt) {
        this.#buckets.delete(key);
        removed += 1;
      }
    }

    return removed;
  }
}

export function createMemoryRateLimit(options: MemoryRateLimitOptions = {}): MemoryRateLimit {
  return new MemoryRateLimit(options);
}
