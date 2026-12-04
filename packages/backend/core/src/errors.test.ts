import { describe, expect, it } from 'vitest';
import { expectedHttpError, HttpError, toHttpError, toRawErrorResponse } from './errors.js';
import { AsyncSchemaError, SchemaIssuesError } from './schema.js';
import { requireAuth } from './auth.js';
import { createApp } from './app.js';
import type { Context } from './context.js';
import type { RequestLike } from './http.js';

describe('дешёвый путь 4xx', () => {
  it('expectedHttpError: instanceof сохранён, стека нет', () => {
    const error = expectedHttpError(400, 'bad', { code: 'validation_error' });

    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('validation_error');
    expect(error.stack).toBeUndefined();
  });

  it('валидационные issues → 400 без стека', () => {
    const error = toHttpError(new SchemaIssuesError([{ message: 'name: string', path: ['name'] }]));

    expect(error).not.toBeNull();
    expect(error?.status).toBe(400);
    expect(error?.stack).toBeUndefined();
    expect(error?.issues).toHaveLength(1);
  });

  it('async-схема (500) сохраняет стек — это неожиданная ошибка', () => {
    const error = toHttpError(new AsyncSchemaError());

    expect(error?.status).toBe(500);
    expect(typeof error?.stack).toBe('string');
  });

  it('requireAuth без principal → 401 без стека', () => {
    const ctx = {
      principal: null,
      messages: { unauthorized: 'Нужен вход' },
    } as unknown as Context;

    try {
      requireAuth().check(ctx);
      throw new Error('guard не бросил');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).stack).toBeUndefined();
    }
  });

  it('ответ 400 по-прежнему в едином формате', () => {
    const response = toRawErrorResponse(
      expectedHttpError(400, 'bad', { code: 'validation_error' }),
      'r-1',
    );

    expect(response.status).toBe(400);
    const body = typeof response.body === 'string' ? response.body : '';
    expect(JSON.parse(body)).toMatchObject({
      ok: false,
      code: 'validation_error',
      requestId: 'r-1',
    });
  });

  it('400 от приложения: в логе error без стека', async () => {
    const fields: Record<string, unknown>[] = [];
    const app = createApp({
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: (_message, logFields) => {
          if (logFields !== undefined) fields.push({ ...logFields });
        },
        error: () => undefined,
      },
    }).get('/bad', () => {
      throw expectedHttpError(400, 'bad', { code: 'validation_error' });
    });

    const response = await app.fetch(request('/bad'));

    expect(response.status).toBe(400);
    expect(fields[0]?.stack).toBeNull();
  });
});

function request(path: string): RequestLike {
  return {
    url: `http://localhost${path}`,
    pathname: path,
    method: 'GET',
    headers: { get: () => null, has: () => false },
    text: () => Promise.resolve(''),
  };
}
