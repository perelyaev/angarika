import { describe, expect, expectTypeOf, it } from 'vitest';
import { createApp } from './app.js';
import type { StandardSchemaV1 } from './schema.js';

/**
 * Type-тесты: ошибки вывода ловит `tsc --noEmit`, expectTypeOf здесь —
 * документация ожидаемого типа. Четыре эскиза из плана generics.
 */

function objectSchema<T>(check: (value: unknown) => T | undefined): StandardSchemaV1<unknown, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        const output = check(value);
        if (output === undefined) return { issues: [{ message: 'invalid' }] };
        return { value: output };
      },
    },
  };
}

interface UserInput {
  name: string;
  age: number;
}

const userSchema = objectSchema<UserInput>((value) => {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { name?: unknown }).name;
  const age = (value as { age?: unknown }).age;
  if (typeof name !== 'string' || typeof age !== 'number') return undefined;
  return { name, age };
});

interface PageQuery {
  page: number;
}

const pageSchema = objectSchema<PageQuery>((value) => {
  if (typeof value !== 'object' || value === null) return undefined;
  const page = Number((value as { page?: unknown }).page);
  if (!Number.isInteger(page) || page < 1) return undefined;
  return { page };
});

describe('вывод типов из схем', () => {
  it('1. body есть, query нет', () => {
    createApp().post('/users', {
      body: userSchema,
      handler: (ctx) => {
        expectTypeOf(ctx.body).toEqualTypeOf<UserInput>();
        expectTypeOf(ctx.input.query).toEqualTypeOf<undefined>();
        return ctx.body.name;
      },
    });
  });

  it('2. body нет, query есть', () => {
    createApp().get('/list', {
      query: pageSchema,
      handler: (ctx) => {
        expectTypeOf(ctx.input.query).toEqualTypeOf<PageQuery>();
        expectTypeOf(ctx.body).toEqualTypeOf<unknown>();
        return ctx.input.query.page;
      },
    });
  });

  it('3. ни того ни другого — голый хендлер', () => {
    createApp().get('/health', (ctx) => {
      expectTypeOf(ctx.body).toEqualTypeOf<unknown>();
      return 'ok';
    });
  });

  it('4. голый хендлер и объект-конфиг не ломают вывод друг друга', () => {
    const app = createApp();

    app.post('/users', {
      body: userSchema,
      handler: (ctx) => {
        expectTypeOf(ctx.body).toEqualTypeOf<UserInput>();
        return ctx.body.age;
      },
    });

    app.get('/health', (ctx) => {
      expectTypeOf(ctx.body).toEqualTypeOf<unknown>();
      return 'ok';
    });
  });

  it('IR отдаёт пути, методы и схемы из trie', () => {
    const app = createApp()
      .get('/users', () => 'ok')
      .post('/users/:id', { body: userSchema, handler: () => 'ok' })
      .ws('/chat', () => undefined);

    const routes = app.routes();

    expect(routes).toContainEqual({ method: 'GET', path: '/users' });
    expect(routes).toContainEqual({
      method: 'POST',
      path: '/users/:id',
      schemas: { body: userSchema },
    });
    expect(routes).toContainEqual({ method: 'WS', path: '/chat' });
  });
});
