import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { HttpError } from './errors.js';
import type { StandardSchemaV1 } from './schema.js';

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function jsonInit(body: string): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body };
}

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
}

const userSchema = objectSchema<UserInput>((value) => {
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { name?: unknown }).name;
  if (typeof name !== 'string' || name.length === 0) return undefined;
  return { name };
});

describe('валидация роутов', () => {
  it('валидирует body до хендлера', async () => {
    const app = createApp().post('/users', {
      body: userSchema,
      // Тип ctx.body выведен из схемы — каст больше не нужен.
      handler: (ctx) => ({ name: ctx.body.name }),
    });

    const response = await app.fetch(request('/users', jsonInit('{"name":"Аня"}')));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ name: 'Аня' });
  });

  it('невалидное тело — 400 с issues и requestId', async () => {
    const app = createApp().post('/users', {
      body: userSchema,
      handler: () => ({ ok: true }),
    });

    const response = await app.fetch(request('/users', jsonInit('{}')));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ ok: false, code: 'validation_error' });
    expect(body.requestId).toBeTruthy();
    expect(body.issues).toEqual([{ message: 'invalid' }]);
  });

  it('middleware отвечает 401 раньше валидации', async () => {
    const app = createApp();
    app.use(async (ctx, next) => {
      if (ctx.header('authorization') === null) throw new HttpError(401, 'Нет токена');
      await next();
    });

    app.post('/users', { body: userSchema, handler: () => ({ ok: true }) });

    // Тело тоже невалидно, но 401 должен победить.
    const response = await app.fetch(request('/users', jsonInit('{}')));

    expect(response.status).toBe(401);
  });

  it('ctx.validate — ручной путь', async () => {
    const app = createApp().post('/manual', (ctx) => {
      const value = ctx.validate(userSchema, { name: 'Боря' });
      return { name: value.name };
    });

    const response = await app.fetch(request('/manual', jsonInit('{}')));

    await expect(response.json()).resolves.toEqual({ name: 'Боря' });
  });

  it('ctx.validate на невалидных данных — 400', async () => {
    const app = createApp().post('/manual', (ctx) => ctx.validate(userSchema, { name: '' }));

    const response = await app.fetch(request('/manual', jsonInit('{}')));

    expect(response.status).toBe(400);
  });

  it('async-схема в декларативном режиме — понятная ошибка 500', async () => {
    const asyncSchema: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        // eslint-disable-next-line @typescript-eslint/require-await
        async validate(value) {
          return { value };
        },
      },
    };

    const app = createApp().post('/async', {
      body: asyncSchema,
      handler: () => ({ ok: true }),
    });

    const response = await app.fetch(request('/async', jsonInit('{"a":1}')));
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(500);
    expect(body.code).toBe('async_schema');
  });

  it('query: array-ключи собирают все значения, скаляр — последний', async () => {
    const querySchema = objectSchema<{ ids: string[]; page?: string }>((value) => {
      if (typeof value !== 'object' || value === null) return undefined;
      const record = value as { ids?: unknown; page?: unknown };
      if (!Array.isArray(record.ids) || !record.ids.every((id) => typeof id === 'string')) {
        return undefined;
      }
      if (record.page !== undefined && typeof record.page !== 'string') return undefined;
      return {
        ids: record.ids,
        ...(record.page === undefined ? {} : { page: record.page }),
      };
    });
    const app = createApp().get('/query', {
      query: querySchema,
      queryArrays: ['ids'],
      handler: (ctx) => ctx.input.query,
    });

    const multiple = await app.fetch(request('/query?ids=1&ids=2&page=a&page=b'));
    await expect(multiple.json()).resolves.toEqual({ ids: ['1', '2'], page: 'b' });

    const single = await app.fetch(request('/query?ids=3'));
    await expect(single.json()).resolves.toEqual({ ids: ['3'] });
  });

  it('query: __proto__ остаётся own-свойством и не меняет прототип', async () => {
    const passthrough = objectSchema<Record<string, unknown>>((value) =>
      typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined,
    );
    const app = createApp().get('/proto', {
      query: passthrough,
      handler: (ctx) => ({
        keys: Object.keys(ctx.input.query as object).sort(),
        plain: Object.getPrototypeOf(ctx.input.query as object) === Object.prototype,
      }),
    });

    const response = await app.fetch(request('/proto?__proto__=x&page=1'));

    await expect(response.json()).resolves.toEqual({ keys: ['__proto__', 'page'], plain: true });
  });

  it('валидирует query в ctx.input.query', async () => {
    const pageSchema = objectSchema<{ page: number }>((value) => {
      if (typeof value !== 'object' || value === null) return undefined;
      const raw = (value as { page?: unknown }).page;
      const page = Number(raw);
      if (!Number.isInteger(page) || page < 1) return undefined;
      return { page };
    });

    const app = createApp().get('/list', {
      query: pageSchema,
      // ctx.input.query выведен из схемы.
      handler: (ctx) => ({ page: ctx.input.query.page }),
    });

    const response = await app.fetch(request('/list?page=3'));

    await expect(response.json()).resolves.toEqual({ page: 3 });
  });

  it('dev-валидация ответа: расхождение — warn, не 500', async () => {
    const warnings: string[] = [];
    const logger = {
      debug(): void {
        /* no-op */
      },
      info(): void {
        /* no-op */
      },
      warn(message: string): void {
        warnings.push(message);
      },
      error(): void {
        /* no-op */
      },
    };
    const responseSchema = objectSchema<{ ok: boolean }>((value) => {
      if (typeof value !== 'object' || value === null) return undefined;
      const ok = (value as { ok?: unknown }).ok;
      return typeof ok === 'boolean' ? { ok } : undefined;
    });
    const app = createApp({ logger, validateResponses: true }).get('/bad', {
      response: responseSchema,
      handler: () => ({ ok: 'not-a-boolean' }),
    });

    const response = await app.fetch(request('/bad'));

    expect(response.status).toBe(200);
    expect(warnings).toContain('response.validation');
  });

  it('dev-валидация ответа выключена по умолчанию', async () => {
    const warnings: string[] = [];
    const logger = {
      debug(): void {
        /* no-op */
      },
      info(): void {
        /* no-op */
      },
      warn(message: string): void {
        warnings.push(message);
      },
      error(): void {
        /* no-op */
      },
    };
    const responseSchema = objectSchema<{ ok: boolean }>((value) => {
      if (typeof value !== 'object' || value === null) return undefined;
      const ok = (value as { ok?: unknown }).ok;
      return typeof ok === 'boolean' ? { ok } : undefined;
    });
    const app = createApp({ logger }).get('/bad', {
      response: responseSchema,
      handler: () => ({ ok: 'not-a-boolean' }),
    });

    await app.fetch(request('/bad'));

    expect(warnings).not.toContain('response.validation');
  });

  it('route validateResponse:false отключает глобальную проверку', async () => {
    const warnings: string[] = [];
    const logger = {
      debug(): void {
        /* no-op */
      },
      info(): void {
        /* no-op */
      },
      warn(message: string): void {
        warnings.push(message);
      },
      error(): void {
        /* no-op */
      },
    };
    const responseSchema = objectSchema<{ ok: boolean }>((value) => {
      if (typeof value !== 'object' || value === null) return undefined;
      const ok = (value as { ok?: unknown }).ok;
      return typeof ok === 'boolean' ? { ok } : undefined;
    });
    const app = createApp({ logger, validateResponses: true }).get('/bad', {
      response: responseSchema,
      validateResponse: false,
      handler: () => ({ ok: 'not-a-boolean' }),
    });

    await app.fetch(request('/bad'));

    expect(warnings).not.toContain('response.validation');
  });

  it('без схемы тело не валидируется', async () => {
    const app = createApp().post('/raw', (ctx) => ({ body: ctx.body }));

    const response = await app.fetch(request('/raw', jsonInit('{"any":"thing"}')));

    await expect(response.json()).resolves.toEqual({ body: { any: 'thing' } });
  });
});
