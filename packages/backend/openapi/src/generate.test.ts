import { describe, expect, it } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createApp, requireAuth, requireRole, type StandardSchemaV1 } from '@angarika/backend-core';
import { generateOpenApi } from './generate.js';
import type { JsonSchema } from './types.js';

/**
 * ajv v8 по умолчанию — draft-07; спецификация 3.1 — JSON Schema 2020-12,
 * поэтому явно Ajv2020. Голый ajv молча валидировал бы по устаревшему драфту.
 */

const jsonBySchema = new Map<StandardSchemaV1, JsonSchema>();

function schema(json: JsonSchema): StandardSchemaV1 {
  const standard: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) => ({ value }),
    },
  };
  jsonBySchema.set(standard, json);
  return standard;
}

const toJsonSchema = (standard: StandardSchemaV1): JsonSchema | null =>
  jsonBySchema.get(standard) ?? null;

const userBody = schema({
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
});

const userResponse = schema({
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
});

const pageQuery = schema({
  type: 'object',
  properties: { page: { type: 'number' } },
  required: ['page'],
});

const info = { title: 'Test API', version: '1.0.0' };

function makeApp(): ReturnType<typeof createApp> {
  return createApp({ auth: { verify: () => ({ id: 'u1', roles: ['admin'] }) } })
    .get('/users', { query: pageQuery, response: userResponse, handler: () => ({ name: 'Аня' }) })
    .post('/users', {
      body: userBody,
      guards: [requireAuth(), requireRole('admin')],
      handler: () => ({ name: 'Аня' }),
    })
    .get('/users/:id', { handler: () => ({ id: '1' }) })
    .ws('/chat', () => undefined);
}

function request(path: string): Request {
  return new Request(`http://localhost${path}`);
}

describe('generateOpenApi', () => {
  it('пути IR и OpenAPI совпадают в обе стороны, WS отсечён', () => {
    const app = makeApp();
    const spec = generateOpenApi(app.routes(), { info, toJsonSchema });

    const specPaths = new Set(Object.keys(spec.paths));
    const irPaths = new Set(
      app
        .routes()
        .filter((route) => route.method !== 'WS')
        .map((route) => route.path.replace(/:([^/]+)/gu, '{$1}')),
    );

    expect(specPaths).toEqual(irPaths);
    expect(specPaths.has('/chat')).toBe(false);
    expect(specPaths.has('/users/{id}')).toBe(true);
  });

  it('path-параметры — строки и required', () => {
    const spec = generateOpenApi(makeApp().routes(), { info, toJsonSchema });
    const parameters = spec.paths['/users/{id}']?.get?.parameters as
      Record<string, unknown>[] | undefined;

    expect(parameters).toContainEqual({
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string' },
    });
  });

  it('200 с response-схемой и enum кодов в ErrorResponse', () => {
    const spec = generateOpenApi(makeApp().routes(), { info, toJsonSchema });
    const responses = spec.paths['/users']?.get?.responses as Record<string, unknown>;
    const ok = responses['200'] as { content: Record<string, { schema: JsonSchema }> };

    expect(ok.content['application/json']?.schema).toEqual(userResponseJson());

    const properties = spec.components.schemas.ErrorResponse?.properties as
      Record<string, JsonSchema> | undefined;
    if (properties === undefined) throw new Error('нет properties в ErrorResponse');

    const code = properties.code;
    if (code === undefined) throw new Error('нет code в ErrorResponse');

    expect(Array.isArray(code.enum)).toBe(true);
    expect(code.enum).toContain('not_found');
    expect(code.enum).toContain('unauthorized');
  });

  it('401 при guard auth, 403 при roles, 400 при входных схемах, 500 всегда', () => {
    const spec = generateOpenApi(makeApp().routes(), { info, toJsonSchema });
    const post = spec.paths['/users']?.post?.responses as Record<string, unknown>;
    const get = spec.paths['/users']?.get?.responses as Record<string, unknown>;
    const plain = spec.paths['/users/{id}']?.get?.responses as Record<string, unknown>;

    expect(post['400']).toBeDefined();
    expect(post['401']).toBeDefined();
    expect(post['403']).toBeDefined();
    expect(post['500']).toBeDefined();
    expect(get['400']).toBeDefined();
    expect(get['401']).toBeUndefined();
    expect(plain['400']).toBeUndefined();
    expect(plain['500']).toBeDefined();
  });

  it('security появляется при guards', () => {
    const spec = generateOpenApi(makeApp().routes(), { info, toJsonSchema });
    const post = spec.paths['/users']?.post;

    expect(post?.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.components.securitySchemes?.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });

  it('схема без JSON Schema — TypeError с путём и полем', () => {
    const unknownSchema: StandardSchemaV1 = {
      '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) },
    };
    const app = createApp().post('/broken', { body: unknownSchema, handler: () => 'ok' });

    expect(() => generateOpenApi(app.routes(), { info, toJsonSchema })).toThrow(
      /POST \/broken: схема body не умеет JSON Schema/u,
    );
  });

  it('ответы соответствуют схемам спеки (Ajv 2020-12)', async () => {
    const app = makeApp();
    const spec = generateOpenApi(app.routes(), { info, toJsonSchema });
    const ajv = new Ajv2020({ strict: false });

    const errorSchema = spec.components.schemas.ErrorResponse;
    if (errorSchema === undefined) throw new Error('нет ErrorResponse');
    const errorValidate = ajv.compile(errorSchema);
    const missing = await app.fetch(request('/missing'));
    expect(errorValidate(await missing.json())).toBe(true);

    const responses = spec.paths['/users']?.get?.responses as Record<string, unknown>;
    const ok = responses['200'] as { content: Record<string, { schema: JsonSchema }> };
    const okSchema = ok.content['application/json']?.schema;
    if (okSchema === undefined) throw new Error('нет схемы 200');

    const okValidate = ajv.compile(okSchema);
    const okResponse = await app.fetch(request('/users?page=1'));
    expect(okValidate(await okResponse.json())).toBe(true);
  });

  it('array в query — style=form, explode=true (повторяющиеся параметры)', () => {
    const idsQuery = schema({
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' } } },
      required: ['ids'],
    });
    const app = createApp().get('/ids', { query: idsQuery, handler: () => undefined });
    const spec = generateOpenApi(app.routes(), { info, toJsonSchema });
    const operation = spec.paths['/ids']?.get as {
      parameters?: Record<string, unknown>[];
    };

    expect(operation.parameters?.[0]).toMatchObject({
      name: 'ids',
      in: 'query',
      style: 'form',
      explode: true,
    });
  });
});

function userResponseJson(): JsonSchema {
  return {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
  };
}
