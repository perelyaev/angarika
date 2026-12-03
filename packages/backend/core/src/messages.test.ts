import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { defaultMessages } from './messages.js';
import type { StandardSchemaV1 } from './schema.js';

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://localhost${path}`, init);
}

function jsonInit(body: string): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body };
}

const nameSchema: StandardSchemaV1<unknown, { name: string }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (typeof value !== 'object' || value === null) return { issues: [{ message: 'invalid' }] };
      const name = (value as { name?: unknown }).name;
      if (typeof name !== 'string') return { issues: [{ message: 'invalid' }] };
      return { value: { name } };
    },
  },
};

async function errorBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe('словарь сообщений', () => {
  it('по умолчанию — тексты из defaultMessages', async () => {
    const app = createApp();

    expect(await errorBody(await app.fetch(request('/missing')))).toMatchObject({
      code: 'not_found',
      error: defaultMessages.not_found,
    });

    app.get('/boom', () => {
      throw new Error('секрет');
    });

    expect(await errorBody(await app.fetch(request('/boom')))).toMatchObject({
      code: 'internal_error',
      error: defaultMessages.internal_error,
    });
  });

  it('частичный override: изменённый код — новый текст, остальные дефолтные', async () => {
    const app = createApp({ messages: { not_found: 'Нет такого пути' } });

    const missing = await app.fetch(request('/missing'));
    expect(await errorBody(missing)).toMatchObject({
      code: 'not_found',
      error: 'Нет такого пути',
    });

    app.get('/boom', () => {
      throw new Error('секрет');
    });

    const boom = await app.fetch(request('/boom'));
    expect(await errorBody(boom)).toMatchObject({
      code: 'internal_error',
      error: defaultMessages.internal_error,
    });
  });

  it('override доходит до ошибок валидации', async () => {
    const app = createApp({ messages: { validation_error: 'Некорректные данные' } });
    app.post('/users', { body: nameSchema, handler: () => ({ ok: true }) });

    const response = await app.fetch(request('/users', jsonInit('{}')));

    expect(await errorBody(response)).toMatchObject({
      code: 'validation_error',
      error: 'Некорректные данные',
    });
  });

  it('полный override не ломает формат ошибки', async () => {
    const app = createApp({
      messages: { ...defaultMessages, not_found: '404', internal_error: '500' },
    });

    expect(await errorBody(await app.fetch(request('/missing')))).toMatchObject({
      code: 'not_found',
      error: '404',
    });
  });
});
