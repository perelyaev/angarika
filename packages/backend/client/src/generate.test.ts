import { describe, expect, it } from 'vitest';
import { createApp, requireAuth, type StandardSchemaV1 } from '@angarika/core';
import { generateClient } from './generate.js';

type JsonSchema = Record<string, unknown>;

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

const body = schema({
  type: 'object',
  required: ['name', 'profile'],
  properties: {
    name: { type: 'string' },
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
      items: { type: 'object', required: ['id'], properties: { id: { type: 'number' } } },
    },
  },
});

const query = schema({
  type: 'object',
  properties: { page: { type: 'number' }, sort: { type: 'string', enum: ['asc', 'desc'] } },
});

const userResponse = schema({
  type: 'object',
  required: ['id', 'name'],
  properties: { id: { type: 'number' }, name: { type: 'string' } },
});

const inbound = schema({
  type: 'object',
  required: ['text'],
  properties: { text: { type: 'string' } },
});
const outbound = schema({
  type: 'object',
  properties: { from: { type: 'string' } },
});

function makeApp(): ReturnType<typeof createApp> {
  return createApp({ auth: { verify: () => ({ id: 'u1' }) } })
    .get('/users', { query, response: userResponse, handler: () => ({ id: 1, name: 'x' }) })
    .get('/users/:id', {
      response: userResponse,
      errors: ['not_found'],
      handler: () => ({ id: 1, name: 'x' }),
    })
    .post('/users', {
      body,
      response: userResponse,
      errors: ['conflict', 'too_many_requests'],
      guards: [requireAuth()],
      handler: () => ({ id: 1, name: 'x' }),
    })
    .ws('/chat', { messages: { inbound, outbound }, handler: () => undefined });
}

describe('generateClient', () => {
  const files = generateClient(makeApp().routes(), { toJsonSchema });

  it('рождает четыре файла', () => {
    expect(Object.keys(files)).toEqual(['types.ts', 'errors.ts', 'client.ts', 'ws.ts']);
  });

  it('types.ts: optional, nullable, enum, default, вложенность', () => {
    const types = files['types.ts'] ?? '';

    expect(types).toContain('export interface PostUsersBody');
    expect(types).toContain('name: string;');
    expect(types).toContain('role?: "admin" | "member";');
    expect(types).toContain('nickname?: string | null;');
    expect(types).toContain('size?: string;');
    expect(types).toContain('profile: { city: string; bio?: string };');
    expect(types).toContain('tags?: { id: number }[];');
  });

  it('двоеточие в статическом сегменте не становится параметром', () => {
    const app = createApp().get('/time/12:30', () => ({ ok: true }));
    const generated = generateClient(app.routes(), { toJsonSchema });
    const client = generated['client.ts'] ?? '';

    expect(client).toContain('12:30');
    expect(client).not.toContain('encodeURIComponent(30)');
  });

  it('схемы с разным порядком ключей дают один тип', () => {
    const first = schema({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' } },
    });
    const second = schema({
      properties: { b: { type: 'number' }, a: { type: 'string' } },
      type: 'object',
    });
    const app = createApp()
      .post('/one', { body: first, handler: () => ({}) })
      .post('/two', { body: second, handler: () => ({}) });

    const generated = generateClient(app.routes(), { toJsonSchema });
    const types = generated['types.ts'] ?? '';

    expect(types).toContain('PostOneBody');
    expect(types).not.toContain('PostTwoBody');
  });

  it('ws.ts ловит битый JSON и закрывает сокет кодом 1007', () => {
    const app = createApp().ws('/chat', {
      messages: { outbound },
      handler: () => undefined,
    });

    const generated = generateClient(app.routes(), { toJsonSchema });
    const ws = generated['ws.ts'] ?? '';

    expect(ws).toContain('try {');
    expect(ws).toContain('1007');
    expect(ws).toContain('handlers.onClose?.(1007');
  });

  it('types.ts: query-поля опциональны, enum — union', () => {
    const types = files['types.ts'] ?? '';

    expect(types).toContain('export interface GetUsersQuery');
    expect(types).toContain('page?: number;');
    expect(types).toContain('sort?: "asc" | "desc";');
  });

  it('client.ts: функции на маршрут, путь и query', () => {
    const client = files['client.ts'] ?? '';

    expect(client).toContain(
      'getUsers(query?: GetUsersQuery, requestOptions?: RequestOptions): Promise<GetUsersResponse>',
    );
    // response-схема общая для двух маршрутов — дедуплицирована в один тип.
    expect(client).toContain(
      'getUsersId(id: string, requestOptions?: RequestOptions): Promise<GetUsersResponse>',
    );
    expect(client).toContain(
      'postUsers(body: PostUsersBody, requestOptions?: RequestOptions): Promise<GetUsersResponse>',
    );
    expect(client).toContain('"/users/" + encodeURIComponent(id)');
    expect(client).toContain(
      `return call<GetUsersResponse>('POST', "/users", { body }, requestOptions);`,
    );
  });

  it('client.ts: AbortSignal в init и RequestOptions на каждом методе', () => {
    const client = files['client.ts'] ?? '';

    // P0: фетчеры useQuery/useMutation получают signal и прокидывают его в fetch.
    expect(client).toContain('signal?: AbortSignal;');
    expect(client).toContain('export interface RequestOptions');
    expect(client).toContain('const signal = requestOptions.signal ?? options.signal;');
    expect(client).toContain('if (signal !== undefined) init.signal = signal;');
    expect(client).toContain('fetchImpl(url, init)');
    // Каждый сгенерированный метод принимает опции вызова последним аргументом
    // и передаёт их в call — иначе отмена из UI не работает.
    expect(client.match(/requestOptions\?: RequestOptions/gu)?.length).toBe(3);
    expect(client.match(/, requestOptions\);/gu)?.length).toBe(3);
  });

  it('client.ts: дефолтный signal клиента перекрывается сигналом вызова', () => {
    const client = files['client.ts'] ?? '';

    expect(client).toContain('signal?: AbortSignal;');
    expect(client).toMatch(/interface ClientOptions \{[\s\S]*signal\?: AbortSignal;[\s\S]*\}/u);
  });

  it('errors.ts: встроенные коды + коды маршрутов', () => {
    const errors = files['errors.ts'] ?? '';

    expect(errors).toContain('"validation_error"');
    expect(errors).toContain('"not_found"');
    expect(errors).toContain('"conflict"');
    expect(errors).toContain('"too_many_requests"');
  });

  it('ws.ts: типизированные подписки и фабрика сокета', () => {
    const types = files['types.ts'] ?? '';
    const ws = files['ws.ts'] ?? '';

    expect(types).toContain('export interface WsChatInbound');
    expect(types).toContain('export interface WsChatOutbound');
    expect(ws).toContain('export function connectWsChat');
    expect(ws).toContain('factory: (url: string) => WebSocketLike');
    expect(ws).toContain("import type { WsChatInbound, WsChatOutbound } from './types.js';");
  });

  it('самодостаточность: нет импортов @angarika и следов guards', () => {
    const serialized = JSON.stringify(files);

    expect(serialized).not.toContain('@angarika');
    expect(serialized).not.toContain('requireAuth');
    expect(serialized).not.toContain('check');
  });

  it('детерминизм: два прогона идентичны', () => {
    const routes = makeApp().routes();

    expect(generateClient(routes, { toJsonSchema })).toEqual(
      generateClient(routes, { toJsonSchema }),
    );
  });

  it('wildcard: rest-параметр кодируется по сегментам', () => {
    const app = createApp().get('/files/*', { handler: () => undefined });
    const wildcardFiles = generateClient(app.routes(), { toJsonSchema });
    const client = wildcardFiles['client.ts'] ?? '';

    expect(client).toContain(
      'getFiles(rest: string, requestOptions?: RequestOptions): Promise<unknown>',
    );
    expect(client).toContain(`"/files/" + rest.split('/').map(encodeURIComponent).join('/')`);
  });

  it('array query: повторяющиеся параметры в клиенте', () => {
    const idsQuery = schema({
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' } } },
    });
    const app = createApp().get('/ids', { query: idsQuery, handler: () => undefined });
    const files = generateClient(app.routes(), { toJsonSchema });
    const client = files['client.ts'] ?? '';
    const types = files['types.ts'] ?? '';

    expect(types).toContain('ids?: string[]');
    expect(client).toContain('for (const item of value) search.append(key, String(item))');
  });

  it('union в массиве оборачивается в скобки', () => {
    const unionQuery = schema({
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        },
      },
    });
    const app = createApp().get('/union', { query: unionQuery, handler: () => undefined });
    const types = generateClient(app.routes(), { toJsonSchema })['types.ts'] ?? '';

    expect(types).toContain('ids?: (string | number)[]');
  });

  it('дубли path-параметров дают один аргумент', () => {
    // Чужой/старый IR может содержать дубль; сервер такой роут уже отклоняет,
    // но генератор обязан остаться защитой от невалидных артефактов.
    const routes = [{ method: 'GET', path: '/dup/:id/:id' }] as Parameters<
      typeof generateClient
    >[0];
    const client = generateClient(routes, { toJsonSchema })['client.ts'] ?? '';

    expect(client).toContain('(id: string, requestOptions?: RequestOptions)');
    expect(client).not.toContain('id: string, id: string');
    expect(client).toContain(`"/dup/" + encodeURIComponent(id) + "/" + encodeURIComponent(id)`);
  });

  it('экранирует кавычку и бэктик в пути', () => {
    const path = '/evil`${x}"';
    const app = createApp().get(path, () => ({ ok: true }));

    const client = generateClient(app.routes(), { toJsonSchema })['client.ts'] ?? '';

    expect(client).toContain(JSON.stringify(path));
    expect(client).not.toContain(`\`${path}\``);
  });

  it('коллизия имён типов — TypeError, а не «последний выиграл»', () => {
    const first = schema({ type: 'object', properties: { a: { type: 'string' } } });
    const second = schema({ type: 'object', properties: { b: { type: 'number' } } });
    // Ручной IR: App такой роут уже отклоняет на регистрации, но генератор
    // остаётся защитой для чужих/старых артефактов.
    const routes = [
      { method: 'GET', path: '/users/:id', schemas: { response: first } },
      { method: 'GET', path: '/users:id', schemas: { response: second } },
    ] as Parameters<typeof generateClient>[0];

    expect(() => generateClient(routes, { toJsonSchema })).toThrow(TypeError);
  });

  it('коллизия имён методов — TypeError с обоими роутами', () => {
    const routes = [
      { method: 'GET', path: '/users/:id' },
      { method: 'GET', path: '/users:id' },
    ] as Parameters<typeof generateClient>[0];

    expect(() => generateClient(routes, { toJsonSchema })).toThrow(
      /getUsersId.*GET \/users\/:id.*GET \/users:id/u,
    );
  });
});
