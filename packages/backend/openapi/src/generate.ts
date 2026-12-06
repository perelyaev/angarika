import {
  errorCodes,
  operationIdOf,
  type RouteInfo,
  type StandardSchemaV1,
} from '@angarika/backend-core';
import type { JsonSchema, OpenApiDocument, OpenApiInfo, OpenApiServer } from './types.js';

export interface OpenApiOptions {
  info: OpenApiInfo;
  servers?: readonly OpenApiServer[];
  /**
   * Конвертер схемы в JSON Schema 2020-12. Генератор не знает про валидаторы:
   * для zod это `(schema) => z.toJSONSchema(schema)`.
   *
   * `null` — схема не умеет JSON Schema; это ошибка экспорта (с путём и полем),
   * а не ядра: правило «валидация на границе».
   */
  toJsonSchema: (schema: StandardSchemaV1) => JsonSchema | null;
}

/**
 * OpenAPI 3.1 из инспекции роутов. Чистая функция: ни I/O, ни состояния.
 *
 * Решения (api.md §4):
 * - WS-роуты отсекаются — их контракт живёт в ws-contract.md;
 * - path-параметры описываются строками (`required: true`);
 * - roles guard'ов в security не маппятся (без кастомных расширений);
 * - ошибки — единый ErrorResponse с enum кодов.
 */
export function generateOpenApi(
  routes: readonly RouteInfo[],
  options: OpenApiOptions,
): OpenApiDocument {
  const paths: Record<string, Record<string, Record<string, unknown>>> = {};

  for (const route of routes) {
    if (route.method === 'WS') continue;

    const path = toOpenApiPath(route.path);
    const operation = buildOperation(route, options);
    const item = (paths[path] ??= {});
    item[route.method.toLowerCase()] = operation;
  }

  const document: OpenApiDocument = {
    openapi: '3.1.0',
    info: options.info,
    paths,
    components: {
      schemas: { ErrorResponse: errorResponseSchema() },
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
  };

  if (options.servers !== undefined) document.servers = [...options.servers];

  return document;
}

function buildOperation(route: RouteInfo, options: OpenApiOptions): Record<string, unknown> {
  const query = schemaJson(route, 'query', options);
  const headers = schemaJson(route, 'headers', options);
  const body = schemaJson(route, 'body', options);
  const response = schemaJson(route, 'response', options);

  const parameters = [
    // Путь уже в OpenAPI-форме: /users/{id} — иначе regex не найдёт параметр.
    ...pathParameters(toOpenApiPath(route.path)),
    ...objectParameters(query, 'query'),
    ...objectParameters(headers, 'header'),
  ];

  const guards = route.guards ?? [];
  const responses: Record<string, Record<string, unknown>> = {
    '200':
      response === undefined
        ? { description: 'OK' }
        : { description: 'OK', content: jsonContent(response) },
    '500': errorResponse('Внутренняя ошибка'),
  };

  if (body !== undefined || query !== undefined || headers !== undefined) {
    responses['400'] = errorResponse('Невалидный вход');
  }

  if (guards.some((guard) => guard.name === 'auth')) {
    responses['401'] = errorResponse('Требуется аутентификация');
  }

  if (guards.some((guard) => (guard.roles?.length ?? 0) > 0)) {
    responses['403'] = errorResponse('Недостаточно прав');
  }

  const operation: Record<string, unknown> = {
    operationId: operationIdOf(route.method, route.path),
    responses,
  };

  if (route.description !== undefined) operation.description = route.description;
  if (parameters.length > 0) operation.parameters = parameters;
  if (body !== undefined) {
    operation.requestBody = { required: true, content: jsonContent(body) };
  }
  if (guards.length > 0) operation.security = [{ bearerAuth: [] }];

  return operation;
}

/** Схема -> JSON Schema; null от конвертера — ошибка экспорта с адресом. */
function schemaJson(
  route: RouteInfo,
  field: 'body' | 'query' | 'headers' | 'response',
  options: OpenApiOptions,
): JsonSchema | undefined {
  const schema = route.schemas?.[field];
  if (schema === undefined) return undefined;

  const json = options.toJsonSchema(schema);
  if (json === null) {
    throw new TypeError(
      `${route.method} ${route.path}: схема ${field} не умеет JSON Schema — экспорт поддерживает только такие схемы`,
    );
  }

  return json;
}

function objectParameters(
  schema: JsonSchema | undefined,
  location: 'query' | 'header',
): Record<string, unknown>[] {
  if (schema?.type !== 'object') return [];

  const properties = schema.properties;
  if (typeof properties !== 'object' || properties === null) return [];

  const required = Array.isArray(schema.required) ? schema.required : [];

  return Object.entries(properties as Record<string, JsonSchema>).map(([name, schema]) => {
    const isArray = schema.type === 'array';

    return {
      name,
      in: location,
      required: required.includes(name),
      schema,
      // OpenAPI: array в query — form/multi, то есть повторяющиеся параметры.
      ...(isArray ? { style: 'form', explode: true } : {}),
    };
  });
}

/** Path-параметры: строки, required: true — формы не обещаем. */
function pathParameters(path: string): Record<string, unknown>[] {
  const names = [...path.matchAll(/\{([^}]+)\}/gu)]
    .map((match) => match[1])
    .filter((name): name is string => typeof name === 'string');

  return names.map((name) => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

function toOpenApiPath(path: string): string {
  return path
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) return `{${segment.slice(1)}}`;
      if (segment === '*') return '{rest}';
      return segment;
    })
    .join('/');
}

function jsonContent(schema: JsonSchema): Record<string, unknown> {
  return { 'application/json': { schema } };
}

function errorResponse(description: string): Record<string, unknown> {
  return {
    description,
    content: jsonContent({ $ref: '#/components/schemas/ErrorResponse' }),
  };
}

function errorResponseSchema(): JsonSchema {
  return {
    type: 'object',
    required: ['ok', 'error', 'code', 'requestId'],
    properties: {
      ok: { type: 'boolean', const: false },
      error: { type: 'string' },
      code: { type: 'string', enum: [...errorCodes] },
      requestId: { type: 'string' },
      issues: { type: 'array', items: { type: 'object' } },
    },
  };
}
