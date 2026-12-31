import { describe, expect, it } from 'vitest';

/** Структурная копия порта: сьют не тянет ядро в зависимости. */
interface RateLimitOptions {
  readonly limit: number;
  readonly windowMs: number;
}

interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly resetAt: number;
}

interface RateLimitPort {
  consume(key: string, options: RateLimitOptions): Promise<RateLimitResult>;
  peek(key: string, options: RateLimitOptions): Promise<RateLimitResult>;
  reset(key: string): Promise<void>;
}

export interface RateLimitContractOptions {
  create: () => RateLimitPort | Promise<RateLimitPort>;
}

/**
 * Общий контракт rate-limit: memory сейчас, Redis в v1.x. Проверяет окно,
 * остаток и изоляцию ключей, а не детали реализации.
 */
export function describeRateLimitContract(title: string, options: RateLimitContractOptions): void {
  describe(`${title}: RateLimitPort contract`, () => {
    it('пропускает limit и отклоняет следующий запрос', async () => {
      const port = await options.create();

      const first = await port.consume('key', { limit: 2, windowMs: 60_000 });
      const second = await port.consume('key', { limit: 2, windowMs: 60_000 });
      const third = await port.consume('key', { limit: 2, windowMs: 60_000 });

      expect(first).toMatchObject({ allowed: true, remaining: 1 });
      expect(second).toMatchObject({ allowed: true, remaining: 0 });
      expect(third).toMatchObject({ allowed: false, remaining: 0 });
    });

    it('разные ключи независимы', async () => {
      const port = await options.create();

      await port.consume('a', { limit: 1, windowMs: 60_000 });
      await expect(port.consume('b', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
        allowed: true,
      });
    });

    it('отказ не сбрасывает окно и не увеличивает счётчик', async () => {
      const port = await options.create();

      const first = await port.consume('deny', { limit: 1, windowMs: 60_000 });
      const denied = await port.consume('deny', { limit: 1, windowMs: 60_000 });
      const deniedAgain = await port.consume('deny', { limit: 1, windowMs: 60_000 });

      expect(first.allowed).toBe(true);
      expect(denied.allowed).toBe(false);
      expect(deniedAgain.allowed).toBe(false);
      expect(denied.resetAt).toBe(first.resetAt);
      expect(deniedAgain.resetAt).toBe(first.resetAt);
    });

    it('resetAt в будущем', async () => {
      const port = await options.create();
      const before = Date.now();
      const result = await port.consume('reset', { limit: 1, windowMs: 60_000 });

      expect(result.resetAt).toBeGreaterThan(before);
    });

    it('невалидные limit/windowMs отклоняются', async () => {
      const port = await options.create();

      await expect(port.consume('bad', { limit: 0, windowMs: 1000 })).rejects.toThrow(RangeError);
      await expect(port.consume('bad', { limit: 1, windowMs: 0 })).rejects.toThrow(RangeError);
    });

    it('параллельные consume не превышают limit', async () => {
      const port = await options.create();

      const results = await Promise.all(
        Array.from({ length: 6 }, () => port.consume('parallel', { limit: 5, windowMs: 60_000 })),
      );

      expect(results.filter((result) => result.allowed)).toHaveLength(5);
    });

    it('после окна лимит снова доступен', async () => {
      const port = await options.create();

      await port.consume('reset', { limit: 1, windowMs: 100 });
      await expect(port.consume('reset', { limit: 1, windowMs: 100 })).resolves.toMatchObject({
        allowed: false,
      });

      await new Promise((resolve) => setTimeout(resolve, 150));

      await expect(port.consume('reset', { limit: 1, windowMs: 100 })).resolves.toMatchObject({
        allowed: true,
      });
    });

    it('пустой ключ отклоняется', async () => {
      const port = await options.create();

      await expect(port.consume('', { limit: 1, windowMs: 1000 })).rejects.toThrow(RangeError);
    });

    it('peek показывает состояние и не расходует лимит', async () => {
      const port = await options.create();

      const fresh = await port.peek('peek', { limit: 2, windowMs: 60_000 });
      expect(fresh).toMatchObject({ allowed: true, remaining: 2 });
      await expect(port.peek('peek', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
        allowed: true,
        remaining: 2,
      });

      await port.consume('peek', { limit: 2, windowMs: 60_000 });
      const afterOne = await port.peek('peek', { limit: 2, windowMs: 60_000 });
      expect(afterOne).toMatchObject({ allowed: true, remaining: 1 });

      // Повторные peek не списывают оставшийся лимит.
      for (let index = 0; index < 3; index += 1) {
        await port.peek('peek', { limit: 2, windowMs: 60_000 });
      }
      await expect(port.consume('peek', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
        allowed: true,
        remaining: 0,
      });
      await expect(port.peek('peek', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
        allowed: false,
        remaining: 0,
      });
    });

    it('peek и reset отклоняют невалидные аргументы', async () => {
      const port = await options.create();

      await expect(port.peek('', { limit: 1, windowMs: 1000 })).rejects.toThrow(RangeError);
      await expect(port.peek('bad', { limit: 0, windowMs: 1000 })).rejects.toThrow(RangeError);
      await expect(port.reset('')).rejects.toThrow(RangeError);
    });

    it('reset снимает блокировку ключа', async () => {
      const port = await options.create();

      await port.consume('reset-key', { limit: 1, windowMs: 60_000 });
      await expect(
        port.consume('reset-key', { limit: 1, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: false });

      await port.reset('reset-key');
      await expect(
        port.consume('reset-key', { limit: 1, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: true });
      // reset идемпотентен: повторный вызов на пустом ключе не падает.
      await port.reset('reset-key');
    });

    it('peek и consume согласованы при смене limit на том же ключе', async () => {
      const port = await options.create();

      for (let index = 0; index < 4; index += 1) {
        await port.consume('limit-change', { limit: 5, windowMs: 60_000 });
      }
      // Строгий лимит виден обоим путям.
      await expect(
        port.peek('limit-change', { limit: 2, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: false, remaining: 0 });
      await expect(
        port.consume('limit-change', { limit: 2, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: false });
      // Мягкий — тоже: 4 из 5 израсходованы, остаток считается от нового лимита.
      await expect(
        port.peek('limit-change', { limit: 10, windowMs: 60_000 }),
      ).resolves.toMatchObject({ allowed: true, remaining: 6 });
    });
  });
}
