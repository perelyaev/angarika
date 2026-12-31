import type { RateLimitOptions, RateLimitPort, RateLimitResult } from '../ports.js';

export interface MemoryRateLimitOptions {
  /** Частота sweep просроченных ключей (в consume). */
  sweepEvery?: number;
  /**
   * Верхняя граница числа ключей. Без `protectBlocked` при переполнении
   * вытесняется самый старый ключ; с ним — только истёкшие, иначе новый ключ
   * получает fail-closed отказ.
   */
  maxKeys?: number;
  /**
   * Вытеснять только незаблокированные ключи (count < limit). Если все ключи
   * активны (не истекли и не заблокированы), новые получают fail-closed отказ:
   * флуд ключами не должен ни снимать блокировки, ни сбрасывать активные
   * счётчики.
   */
  protectBlocked?: boolean;
  now?: () => number;
}

interface Bucket {
  count: number;
  limit: number;
  resetAt: number;
}

const DEFAULT_SWEEP_EVERY = 1000;
const DEFAULT_MAX_KEYS = 100_000;

/** Fixed-window rate limit в памяти процесса. */
export class MemoryRateLimit implements RateLimitPort {
  readonly #buckets = new Map<string, Bucket>();
  readonly #sweepEvery: number;
  readonly #maxKeys: number;
  readonly #protectBlocked: boolean;
  readonly #now: () => number;
  #calls = 0;
  #sweepCursor: Iterator<[string, Bucket]> | null = null;

  constructor(options: MemoryRateLimitOptions = {}) {
    const sweepEvery = options.sweepEvery ?? DEFAULT_SWEEP_EVERY;
    const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    const protectBlocked = options.protectBlocked ?? false;

    if (!Number.isInteger(sweepEvery) || sweepEvery <= 0) {
      throw new RangeError('RateLimit: sweepEvery должен быть положительным целым');
    }
    if (!Number.isInteger(maxKeys) || maxKeys <= 0) {
      throw new RangeError('RateLimit: maxKeys должен быть положительным целым');
    }

    this.#sweepEvery = sweepEvery;
    this.#maxKeys = maxKeys;
    this.#protectBlocked = protectBlocked;
    this.#now = options.now ?? Date.now;
  }

  consume(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    if (key === '') return Promise.reject(new RangeError('RateLimit: key не должен быть пустым'));
    const invalid = validateOptions(options);
    if (invalid !== null) return Promise.reject(invalid);

    const now = this.#now();
    let bucket = this.#buckets.get(key);

    if (bucket === undefined) {
      const overflow = this.#makeRoom(now);
      if (overflow) {
        return Promise.resolve({
          allowed: false,
          remaining: 0,
          resetAt: now + options.windowMs,
        });
      }
      bucket = { count: 0, limit: options.limit, resetAt: now + options.windowMs };
      this.#buckets.set(key, bucket);
    } else if (now >= bucket.resetAt) {
      bucket = { count: 0, limit: options.limit, resetAt: now + options.windowMs };
      this.#buckets.set(key, bucket);
    }
    // Лимит может отличаться между вызовами: bucket помнит последний, чтобы
    // peek и consume отвечали одинаково.
    bucket.limit = options.limit;

    this.#calls += 1;
    if (this.#calls >= this.#sweepEvery) {
      this.#calls = 0;
      // Инкрементальный проход: не сканируем все 100k ключей в одном
      // запросе (p99-всплеск); за один тик проверяем sweepEvery записей.
      this.#sweepSlice(now, this.#sweepEvery);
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
    this.#sweepCursor = null;
    return this.#sweep(this.#now());
  }

  /** Текущее число ключей; для диагностики и тестов границы. */
  get size(): number {
    return this.#buckets.size;
  }

  peek(key: string, options: RateLimitOptions): Promise<RateLimitResult> {
    if (key === '') return Promise.reject(new RangeError('RateLimit: key не должен быть пустым'));
    const invalid = validateOptions(options);
    if (invalid !== null) return Promise.reject(invalid);

    const now = this.#now();
    const bucket = this.#buckets.get(key);
    if (bucket === undefined || now >= bucket.resetAt) {
      if (this.#fullOfActive(now)) {
        // Все ключи активны: новый ключ получит отказ и на consume, значит
        // peek не должен показывать «чисто».
        return Promise.resolve({
          allowed: false,
          remaining: 0,
          resetAt: now + options.windowMs,
        });
      }
      // Чтение не создаёт bucket: иначе «проверка» сама раздувала бы Map.
      return Promise.resolve({
        allowed: true,
        remaining: options.limit,
        resetAt: now + options.windowMs,
      });
    }
    const remaining = Math.max(0, options.limit - bucket.count);
    return Promise.resolve({
      allowed: bucket.count < options.limit,
      remaining,
      resetAt: bucket.resetAt,
    });
  }

  reset(key: string): Promise<void> {
    if (key === '') return Promise.reject(new RangeError('RateLimit: key не должен быть пустым'));
    this.#buckets.delete(key);
    return Promise.resolve();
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

  #sweepSlice(now: number, limit: number): void {
    if (this.#sweepCursor === null) this.#sweepCursor = this.#buckets.entries();

    for (let scanned = 0; scanned < limit; scanned += 1) {
      const next = this.#sweepCursor.next();
      if (next.done === true) {
        this.#sweepCursor = null;
        return;
      }
      if (now >= next.value[1].resetAt) this.#buckets.delete(next.value[0]);
    }
  }

  /**
   * Не даёт Map расти от ротации IP/ключей; вытесняет самый старый bucket.
   * Не делает sweep: O(n) на каждый новый ключ — усилитель под атакой;
   * каденс-sweep уже выполняется в consume.
   */
  #makeRoom(now: number): boolean {
    if (this.#buckets.size < this.#maxKeys) return false;
    // Истёкшее окно — уже не блокировка: его можно освободить первым.
    for (const [candidate, bucket] of this.#buckets) {
      if (now >= bucket.resetAt) {
        this.#buckets.delete(candidate);
        return false;
      }
    }
    if (!this.#protectBlocked) {
      const oldest = this.#buckets.keys().next().value;
      if (oldest !== undefined) this.#buckets.delete(oldest);
      return false;
    }
    // Защищённый режим: активные счётчики не вытесняем вообще — иначе флуд
    // новыми ключами сбрасывал бы лимит жертвы. Пока окна не истекут, новые
    // ключи получают fail-closed.
    return true;
  }

  /** Map заполнена и все ключи активны (не истекли). */
  #fullOfActive(now: number): boolean {
    if (!this.#protectBlocked || this.#buckets.size < this.#maxKeys) return false;
    for (const bucket of this.#buckets.values()) {
      if (now >= bucket.resetAt) return false;
    }
    return true;
  }
}

export function createMemoryRateLimit(options: MemoryRateLimitOptions = {}): MemoryRateLimit {
  return new MemoryRateLimit(options);
}

/** Общая валидация аргументов consume/peek: одна и та же ошибка на оба пути. */
function validateOptions(options: RateLimitOptions): RangeError | null {
  if (!Number.isInteger(options.limit) || options.limit <= 0) {
    return new RangeError('RateLimit: limit должен быть положительным целым');
  }
  if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
    return new RangeError('RateLimit: windowMs должен быть > 0');
  }
  return null;
}
