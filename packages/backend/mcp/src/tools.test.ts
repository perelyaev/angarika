import { describe, expect, it } from 'vitest';
import { createApp, type StandardSchemaV1 } from '@angarika/backend-core';
import { generateTools, type JsonSchema } from './tools.js';

const jsonBySchema = new Map<StandardSchemaV1, JsonSchema>();

function schema(json: JsonSchema): StandardSchemaV1 {
  const standard: StandardSchemaV1 = {
    '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) },
  };
  jsonBySchema.set(standard, json);
  return standard;
}

const toJsonSchema = (standard: StandardSchemaV1): JsonSchema | null =>
  jsonBySchema.get(standard) ?? null;

const bodySchema = schema({
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
});

const listQuery = schema({
  type: 'object',
  properties: { page: { type: 'number' } },
  required: ['page'],
});

function makeApp(): ReturnType<typeof createApp> {
  return createApp()
    .get('/users', {
      query: listQuery,
      description: 'Список пользователей',
      handler: () => [],
    })
    .get('/users/:id', { handler: () => ({ id: '1' }) })
    .post('/users', { body: bodySchema, description: 'Создать пользователя', handler: () => ({}) })
    .ws('/chat', () => undefined);
}

describe('generateTools', () => {
  it('по умолчанию только чтение, WS отсечён', () => {
    const tools = generateTools(makeApp().routes(), { toJsonSchema });

    expect(tools.map((tool) => tool.name)).toEqual(['get_users', 'get_users_id']);
    expect(tools.every((tool) => !tool.mutating)).toBe(true);
  });

  it('mutations: true добавляет write-инструменты', () => {
    const tools = generateTools(makeApp().routes(), { toJsonSchema, mutations: true });

    expect(tools.map((tool) => tool.name)).toContain('post_users');
    expect(tools.find((tool) => tool.name === 'post_users')?.mutating).toBe(true);
  });

  it('inputSchema: path-параметры строкой, body/query в корне', () => {
    const tools = generateTools(makeApp().routes(), { toJsonSchema, mutations: true });
    const byId = tools.find((tool) => tool.name === 'get_users_id');
    const list = tools.find((tool) => tool.name === 'get_users');

    expect(byId?.inputSchema).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    });
    expect(list?.inputSchema).toEqual({
      type: 'object',
      properties: { page: { type: 'number' } },
      required: ['page'],
    });
  });

  it('description и requiresAuth из метаданных роута', () => {
    const app = createApp()
      .post('/users', {
        body: bodySchema,
        description: 'Создать пользователя',
        guards: [],
        handler: () => ({ ok: true }),
      })
      .get('/private', { guards: [], handler: () => 'ok' });

    const tools = generateTools(app.routes(), { toJsonSchema, mutations: true });
    const post = tools.find((tool) => tool.name === 'post_users');

    expect(post?.description).toBe('Создать пользователя');
  });

  it('requiresAuth виден по guards', () => {
    const app = createApp({ auth: { verify: () => null } }).get('/private', {
      guards: [
        {
          name: 'auth',
          check: () => undefined,
        },
      ],
      handler: () => 'ok',
    });
    const tools = generateTools(app.routes(), { toJsonSchema });

    expect(tools[0]?.requiresAuth).toBe(true);
  });

  it('wildcard-роуты в tools не попадают', () => {
    const app = createApp()
      .get('/users', { handler: () => [] })
      .get('/assets/*', { handler: () => undefined });

    const tools = generateTools(app.routes(), { toJsonSchema });

    expect(tools.map((tool) => tool.name)).toEqual(['get_users']);
  });

  it('схема без JSON Schema — TypeError с именем инструмента', () => {
    const unknownSchema: StandardSchemaV1 = {
      '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) },
    };
    const app = createApp().post('/broken', { body: unknownSchema, handler: () => 'ok' });

    expect(() => generateTools(app.routes(), { toJsonSchema, mutations: true })).toThrow(
      /tool post_broken: схема body не умеет JSON Schema/u,
    );
  });

  it('пустое description — инструмент без description, генерация не падает', () => {
    const app = createApp().get('/empty', { description: '', handler: () => 'ok' });
    const tools = generateTools(app.routes(), { toJsonSchema });

    expect(tools[0]?.description).toBeUndefined();
    expect(tools[0]?.inputSchema).toEqual({ type: 'object', properties: {}, required: [] });
  });

  it('description из пробелов — тоже без description', () => {
    const app = createApp().get('/blank', { description: '   ', handler: () => 'ok' });
    const tools = generateTools(app.routes(), { toJsonSchema });

    expect(tools[0]?.description).toBeUndefined();
  });

  it('коллизия operationId в ручном IR — TypeError с обоими путями', () => {
    const routes = [
      { method: 'GET', path: '/users/:id' },
      { method: 'GET', path: '/users:id' },
    ] as Parameters<typeof generateTools>[0];

    expect(() => generateTools(routes, { toJsonSchema })).toThrow(
      /Коллизия operationId «get_users_id».*\/users\/:id.*\/users:id/u,
    );
  });
});
