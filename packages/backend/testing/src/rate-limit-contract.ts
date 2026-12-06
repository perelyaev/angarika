import { describe, expect, it } from 'vitest';
import type { RateLimitPort } from '@angarika/backend-core';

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

    it('после окна лимит снова доступен', async () => {
      const port = await options.create();

      await port.consume('reset', { limit: 1, windowMs: 30 });
      await expect(port.consume('reset', { limit: 1, windowMs: 30 })).resolves.toMatchObject({
        allowed: false,
      });

      await new Promise((resolve) => setTimeout(resolve, 60));

      await expect(port.consume('reset', { limit: 1, windowMs: 30 })).resolves.toMatchObject({
        allowed: true,
      });
    });

    it('пустой ключ отклоняется', async () => {
      const port = await options.create();

      await expect(port.consume('', { limit: 1, windowMs: 1000 })).rejects.toThrow(RangeError);
    });
  });
}
