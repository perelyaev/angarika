import { operationIdOf, type RouteInfo, type StandardSchemaV1 } from '@angarika/backend-core';

export type JsonSchema = Record<string, unknown>;

export interface McpOptions {
  /** Конвертер схемы в JSON Schema — тот же паттерн, что в OpenAPI. */
  toJsonSchema: (schema: StandardSchemaV1) => JsonSchema | null;
  /**
   * Write-инструменты наружу. По умолчанию false: MCP — только чтение,
   * мутации включаются осознанно тем, кто понимает, что делает.
   */
  mutations?: boolean;
}

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema: JsonSchema;
  method: string;
  path: string;
  /** Из guards: агент узнаёт про 401 до вызова. */
  requiresAuth: boolean;
  mutating: boolean;
}

const READ_METHODS = new Set(['GET', 'HEAD']);

/** Чистая функция над IR: WS-роуты отсекаются, mutations фильтруются. */
export function generateTools(routes: readonly RouteInfo[], options: McpOptions): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  const names = new Map<string, string>();

  for (const route of routes) {
    if (route.method === 'WS') continue;
    // Wildcard-роуты не типизируются аргументами (статика, прокси):
    // инструмент без аргументов, который всегда уходит в 404, не нужен.
    if (route.path.includes('*')) continue;

    const name = operationIdOf(route.method, route.path);
    const identity = `${route.method} ${route.path}`;
    const existing = names.get(name);

    // Защита для IR, собранного не через App (внешние/старые артефакты):
    // два инструмента с одним именем неразличимы в tools/list.
    if (existing !== undefined && existing !== identity) {
      throw new TypeError(`Коллизия operationId «${name}»: ${existing} и ${identity}`);
    }

    names.set(name, identity);

    const mutating = !READ_METHODS.has(route.method);
    if (mutating && options.mutations !== true) continue;

    tools.push(buildTool(route, options, mutating));
  }

  return tools;
}

function buildTool(route: RouteInfo, options: McpOptions, mutating: boolean): ToolDefinition {
  const name = operationIdOf(route.method, route.path);
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  for (const parameter of pathParameters(route.path)) {
    properties[parameter] = { type: 'string' };
    required.push(parameter);
  }

  // query, затем body: при конфликте имён приоритет у body.
  for (const field of ['query', 'body'] as const) {
    const schema = route.schemas?.[field];
    if (schema === undefined) continue;

    const json = options.toJsonSchema(schema);
    if (json === null) {
      throw new TypeError(`tool ${name}: схема ${field} не умеет JSON Schema`);
    }

    mergeObject(properties, required, json, field);
  }

  const tool: ToolDefinition = {
    name,
    inputSchema: { type: 'object', properties, required: [...new Set(required)] },
    method: route.method,
    path: route.path,
    requiresAuth: (route.guards ?? []).length > 0,
    mutating,
  };

  // Пустое/пробельное описание — это отсутствие описания, а не пустая карточка.
  const description = route.description?.trim();
  if (description !== undefined && description !== '') {
    tool.description = description;
  }

  return tool;
}

function mergeObject(
  properties: Record<string, JsonSchema>,
  required: string[],
  json: JsonSchema,
  fallback: string,
): void {
  if (json.type === 'object' && typeof json.properties === 'object' && json.properties !== null) {
    Object.assign(properties, json.properties as Record<string, JsonSchema>);

    if (Array.isArray(json.required)) {
      required.push(...json.required.filter((name): name is string => typeof name === 'string'));
    }
    return;
  }

  // Не-объектная схема (массив, примитив): не теряем её, кладём под именем поля.
  properties[fallback] = json;
}

function pathParameters(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/gu)]
    .map((match) => match[1])
    .filter((name): name is string => typeof name === 'string');
}
