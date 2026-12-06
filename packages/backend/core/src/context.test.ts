import { describe, expect, it } from 'vitest';
import { Context } from './context.js';
import type { RequestLike } from './http.js';

function request(
  body: string,
  contentType = 'application/json',
  method = 'POST',
): { request: RequestLike; reads: () => number } {
  let reads = 0;

  return {
    reads: () => reads,
    request: {
      url: 'http://localhost/test',
      method,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null),
        has: (name: string) => name.toLowerCase() === 'content-type',
      },
      text: () => {
        reads += 1;
        return Promise.resolve(body);
      },
    },
  };
}

function context(fake: { request: RequestLike }): Context {
  return new Context(fake.request, {}, 'req-1');
}

describe('Context.parseBody', () => {
  it('пустой POST кэшируется: второй вызов не читает stream', async () => {
    const fake = request('');
    const ctx = context(fake);

    await expect(ctx.parseBody()).resolves.toBeNull();
    await expect(ctx.parseBody()).resolves.toBeNull();

    expect(fake.reads()).toBe(1);
  });

  it('параллельные вызовы делают одно чтение', async () => {
    const fake = request('{"name":"Алиса"}');
    const ctx = context(fake);

    const [first, second] = await Promise.all([ctx.parseBody(), ctx.parseBody()]);

    expect(first).toEqual({ name: 'Алиса' });
    expect(second).toBe(first);
    expect(fake.reads()).toBe(1);
  });

  it('GET не читает тело', async () => {
    const fake = request('', 'application/json', 'GET');
    const ctx = context(fake);

    await expect(ctx.parseBody()).resolves.toBeNull();
    expect(fake.reads()).toBe(0);
  });
});
