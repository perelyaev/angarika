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
