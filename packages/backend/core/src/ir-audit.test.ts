import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { requireAuth } from './auth.js';
import { operationIdOf } from './naming.js';
import type { StandardSchemaV1 } from './schema.js';

type JsonSchema = Record<string, unknown>;

const jsonBySchema = new Map<StandardSchemaV1, JsonSchema>();

function schema(json: JsonSchema): StandardSchemaV1 {
  const standard: StandardSchemaV1 = {
    '~standard': { version: 1, vendor: 'audit', validate: (value) => ({ value }) },
  };
  jsonBySchema.set(standard, json);
  return standard;
}

const toJsonSchema = (standard: StandardSchemaV1): JsonSchema | null =>
  jsonBySchema.get(standard) ?? null;

/** Все конструкции сразу: optional, nullable, enum, default, вложенность. */
const bodyJson: JsonSchema = {
  type: 'object',
  required: ['name', 'profile'],
  properties: {
    name: { type: 'string' },
    age: { type: 'number' },
    role: { type: 'string', enum: ['admin', 'member'] },
    nickname: { type: ['string', 'null'] },
    size: { type: 'string', default: 'm' },
    profile: {
      type: 'object',
      required: ['city'],
      properties: { city: { type: 'string' }, bio: { type: 'string' } },
    },
    tags: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'number' }, label: { type: 'string' } },
      },
    },
  },
};

const queryJson: JsonSchema = {
  type: 'object',
  properties: {
    page: { type: 'number' },
    sort: { type: 'string', enum: ['asc', 'desc'] },
  },
};

const responseJson: JsonSchema = {
  type: 'object',
  required: ['id', 'name'],
  properties: { id: { type: 'number' }, name: { type: 'string' } },
};

const inboundJson: JsonSchema = {
  type: 'object',
  required: ['text'],
  properties: { text: { type: 'string' } },
};
const outboundJson: JsonSchema = { type: 'object', properties: { from: { type: 'string' } } };

describe('аудит достаточности IR', () => {
  const body = schema(bodyJson);
  const query = schema(queryJson);
  const response = schema(responseJson);
  const inbound = schema(inboundJson);
  const outbound = schema(outboundJson);

  const app = createApp({ auth: { verify: () => ({ id: 'u1' }) } })
    .post('/items', {
      body,
      query,
      response,
      errors: ['conflict', 'validation_error'],
      description: 'Создать элемент',
      guards: [requireAuth()],
      handler: () => ({ id: 1, name: 'x' }),
    })
    .ws('/chat', { messages: { inbound, outbound }, handler: () => undefined });

  it('IR отдаёт схемы целиком, без плоской проекции', () => {
    const post = app.routes().find((route) => route.method === 'POST');

    expect(post?.schemas?.body).toBe(body);
    expect(post?.schemas?.query).toBe(query);
    expect(post?.schemas?.response).toBe(response);
    expect(post?.description).toBe('Создать элемент');
    expect(post?.guards?.map((guard) => guard.name)).toEqual(['auth']);
    expect(post?.errors).toEqual(['conflict', 'validation_error']);
  });

  it('WS messages доходят с обеими схемами', () => {
    const ws = app.routes().find((route) => route.method === 'WS');

    expect(ws?.messages).toEqual({ inbound, outbound });
  });

  it('optional/nullable/enum/default/вложенность не теряются схемой', () => {
    const json = toJsonSchema(body);
    if (json === null) throw new Error('нет JSON Schema');

    expect(json.required).toEqual(['name', 'profile']);
    const properties = json.properties as Record<string, JsonSchema>;

    // optional: не в required
    expect(json.required).not.toContain('age');
    // nullable: type-массив
    expect(properties.nickname).toEqual({ type: ['string', 'null'] });
    // enum: литералы
    expect(properties.role).toEqual({ type: 'string', enum: ['admin', 'member'] });
    // default
    expect(properties.size).toEqual({ type: 'string', default: 'm' });
    // вложенность: объект в объекте
    expect(properties.profile).toMatchObject({
      type: 'object',
      required: ['city'],
    });
    // массив объектов
    expect(properties.tags).toMatchObject({ type: 'array', items: { type: 'object' } });
  });

  it('порядок обхода стабилен: два вызова routes() идентичны', () => {
    const first = app.routes();
    const second = app.routes();

    expect(first).toEqual(second);
    expect(first.map((route) => `${route.method} ${route.path}`)).toEqual([
      'POST /items',
      'WS /chat',
    ]);
  });

  it('имена детерминированы и уникальны на уровне ядра', () => {
    expect(operationIdOf('GET', '/users/:id')).toBe('get_users_id');
    expect(operationIdOf('GET', '/users/:id')).toBe(operationIdOf('GET', '/users/:id'));
  });
});
