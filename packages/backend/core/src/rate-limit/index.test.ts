import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { RequestLike } from '../http.js';
import { createMemoryRateLimit } from './memory.js';
import { rateLimit } from './middleware.js';

function request(ip: string): RequestLike {
  return {
    url: 'http://localhost/limited',
    pathname: '/limited',
    method: 'GET',
    ip,
    headers: { get: () => null, has: () => false },
    text: () => Promise.resolve(''),
  };
}

describe('MemoryRateLimit', () => {
  it('пропускает limit и отклоняет следующий в окне', async () => {
    let now = 1_000;
    const limiter = createMemoryRateLimit({ now: () => now });

    await expect(limiter.consume('ip', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 1,
    });
    await expect(limiter.consume('ip', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.consume('ip', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: false,
      remaining: 0,
    });

    now += 1001;
    await expect(limiter.consume('ip', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('разные ключи не мешают друг другу', async () => {
    const limiter = createMemoryRateLimit();

    await limiter.consume('a', { limit: 1, windowMs: 1000 });
    await expect(limiter.consume('b', { limit: 1, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('sweep удаляет просроченные bucket', async () => {
    let now = 0;
    const limiter = createMemoryRateLimit({ now: () => now });

    await limiter.consume('a', { limit: 1, windowMs: 10 });
    now = 11;

    expect(limiter.sweep()).toBe(1);
  });

  it('maxKeys вытесняет старые ключи и не растёт бесконечно', async () => {
    const limiter = createMemoryRateLimit({ maxKeys: 2 });

    await limiter.consume('a', { limit: 1, windowMs: 60_000 });
    await limiter.consume('b', { limit: 1, windowMs: 60_000 });
    await limiter.consume('c', { limit: 1, windowMs: 60_000 });

    expect(limiter.size).toBe(2);
    await expect(limiter.consume('a', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('peek не расходует лимит и не создаёт ключ', async () => {
    let now = 0;
    const limiter = createMemoryRateLimit({ now: () => now });

    await expect(limiter.peek('a', { limit: 2, windowMs: 1000 })).resolves.toEqual({
      allowed: true,
      remaining: 2,
      resetAt: 1000,
    });
    expect(limiter.size).toBe(0);

    await limiter.consume('a', { limit: 2, windowMs: 1000 });
    await expect(limiter.peek('a', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 1,
    });
    // Три peek не съедают оставшийся лимит.
    for (let index = 0; index < 3; index += 1) {
      await limiter.peek('a', { limit: 2, windowMs: 1000 });
    }
    await expect(limiter.consume('a', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 0,
    });
    await expect(limiter.peek('a', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: false,
      remaining: 0,
    });

    now = 1001;
    await expect(limiter.peek('a', { limit: 2, windowMs: 1000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 2,
    });
  });

  it('reset снимает блокировку ключа', async () => {
    const limiter = createMemoryRateLimit();
    await limiter.consume('a', { limit: 1, windowMs: 60_000 });
    await expect(limiter.consume('a', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
    await limiter.reset('a');
    await expect(limiter.consume('a', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });

  it('protectBlocked не вытесняет заблокированные ключи, а при переполнении даёт fail-closed', async () => {
    const limiter = createMemoryRateLimit({ maxKeys: 2, protectBlocked: true });
    await limiter.consume('blocked-1', { limit: 1, windowMs: 60_000 });
    await limiter.consume('blocked-1', { limit: 1, windowMs: 60_000 });
    await limiter.consume('blocked-2', { limit: 1, windowMs: 60_000 });
    await limiter.consume('blocked-2', { limit: 1, windowMs: 60_000 });
    expect(limiter.size).toBe(2);

    // Флуд новым ключом не снимает блокировки: отказ, счётчик не растёт.
    await expect(limiter.consume('flood', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
    expect(limiter.size).toBe(2);
    await expect(limiter.peek('blocked-1', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('protectBlocked не вытесняет активные счётчики: новые ключи получают отказ', async () => {
    const limiter = createMemoryRateLimit({ maxKeys: 2, protectBlocked: true });
    await limiter.consume('active', { limit: 5, windowMs: 60_000 });
    await limiter.consume('blocked', { limit: 1, windowMs: 60_000 });
    await limiter.consume('blocked', { limit: 1, windowMs: 60_000 });

    // Счётчик жертвы активен: вытеснять его флудом нельзя, иначе лимит
    // сбрасывается. Новый ключ получает fail-closed.
    await expect(limiter.consume('new', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
    expect(limiter.size).toBe(2);
    // Счётчик жертвы сохранил прогресс: осталось 4 из 5.
    await expect(limiter.peek('active', { limit: 5, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 4,
    });
    await expect(limiter.peek('blocked', { limit: 1, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
  });

  it('peek и consume согласованы при смене limit на том же ключе', async () => {
    const limiter = createMemoryRateLimit();
    for (let index = 0; index < 4; index += 1) {
      await limiter.consume('same', { limit: 5, windowMs: 60_000 });
    }
    // Более строгий лимит виден обоим путям: и peek, и consume говорят «нет».
    await expect(limiter.peek('same', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
      remaining: 0,
    });
    await expect(limiter.consume('same', { limit: 2, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: false,
    });
    // Более мягкий — тоже: 4 из 5 уже израсходованы.
    await expect(limiter.peek('same', { limit: 10, windowMs: 60_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 6,
    });
  });

  it('fail-closed переполнения виден и через peek, и снимается по окну', async () => {
    let now = 1_000;
    const limiter = createMemoryRateLimit({
      maxKeys: 1,
      protectBlocked: true,
      now: () => now,
    });
    await limiter.consume('blocked', { limit: 1, windowMs: 1_000 });
    await limiter.consume('blocked', { limit: 1, windowMs: 1_000 });
    await expect(limiter.consume('flood', { limit: 1, windowMs: 1_000 })).resolves.toMatchObject({
      allowed: false,
    });

    // Ключа flood нет в Map, но peek обязан вернуть отказ: иначе обход через
    // «проверить, потом зайти с верным паролем».
    await expect(limiter.peek('flood', { limit: 1, windowMs: 1_000 })).resolves.toEqual({
      allowed: false,
      remaining: 0,
      resetAt: 2_000,
    });

    now = 2_001;
    await expect(limiter.peek('flood', { limit: 1, windowMs: 1_000 })).resolves.toMatchObject({
      allowed: true,
      remaining: 1,
    });
    await expect(limiter.consume('flood', { limit: 1, windowMs: 1_000 })).resolves.toMatchObject({
      allowed: true,
    });
  });
});

describe('rateLimit middleware', () => {
  it('пустой ключ middleware не превращается в 500', async () => {
    const limiter = createMemoryRateLimit();
    const app = createApp()
      .use(rateLimit(limiter, { limit: 1, windowMs: 60_000, key: () => '' }))
      .get('/limited', () => 'ok');

    expect((await app.handle(request('203.0.113.1'))).status).toBe(200);
    expect((await app.handle(request('203.0.113.2'))).status).toBe(429);
  });

  it('отдаёт 429 с кодом too_many_requests', async () => {
    const limiter = createMemoryRateLimit();
    const app = createApp()
      .use(rateLimit(limiter, { limit: 1, windowMs: 60_000 }))
      .get('/limited', () => 'ok');

    const first = await app.handle(request('203.0.113.1'));
    const second = await app.handle(request('203.0.113.1'));

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(JSON.parse(second.body as string)).toMatchObject({
      ok: false,
      code: 'too_many_requests',
    });
  });
});
