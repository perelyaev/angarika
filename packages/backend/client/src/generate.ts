import { operationIdOf, type RouteInfo, type StandardSchemaV1 } from '@angarika/core';

type JsonSchema = Record<string, unknown>;

export interface ClientOptions {
  /** Конвертер схемы в JSON Schema — тот же паттерн, что у OpenAPI/MCP. */
  toJsonSchema: (schema: StandardSchemaV1) => JsonSchema | null;
}

/** Встроенные коды ядра: их может вернуть любой маршрут. */
const BUILTIN_ERROR_CODES = [
  'validation_error',
  'invalid_body',
  'payload_too_large',
  'unauthorized',
  'forbidden',
  'not_found',
  'internal_error',
] as const;

/**
 * Чистая функция: IR → файлы клиента в памяти.
 *
 * Writer отдельно — побайтовый гейт и тесты работают без файловой системы.
 * Никаких Date и сортировок: порядок блоков = порядок регистрации маршрутов.
 */
export function generateClient(
  routes: readonly RouteInfo[],
  options: ClientOptions,
): Record<string, string> {
  const types = new TypeRegistry();
  const errors = new Set<string>(BUILTIN_ERROR_CODES);
  const methods: string[] = [];
  const clientTypes: string[] = [];
  const wsBlocks: string[] = [];
  const wsTypes: string[] = [];
  const methodNames = new Map<string, string>();
  const wsNames = new Map<string, string>();

  for (const route of routes) {
    if (route.method === 'WS') {
      collectWebSocket(route, options, types, wsTypes, wsBlocks, wsNames);
      continue;
    }

    collectHttp(route, options, types, errors, methods, clientTypes, methodNames);
  }

  const files: Record<string, string> = {};

  files['types.ts'] = types.render();

  files['errors.ts'] = renderErrors([...errors]);

  files['client.ts'] = renderClient(methods, [...new Set(clientTypes)]);

  if (wsBlocks.length > 0) {
    files['ws.ts'] = renderWebSocket(wsTypes, wsBlocks);
  }

  return files;
}

// --- HTTP ------------------------------------------------------------------

function collectHttp(
  route: RouteInfo,
  options: ClientOptions,
  types: TypeRegistry,
  errors: Set<string>,
  methods: string[],
  clientTypes: string[],
  methodNames: Map<string, string>,
): void {
  const fn = camel(operationIdOf(route.method, route.path));

  // Разные пути могут дать одно имя (например, :id и :name): молчаливая
  // перезапись метода — невалидный TS и потерянный роут, поэтому отказ.
  const owner = methodNames.get(fn);
  if (owner !== undefined) {
    throw new TypeError(`Клиент: имя метода ${fn} занято ${owner} и ${route.method} ${route.path}`);
  }
  methodNames.set(fn, `${route.method} ${route.path}`);

  for (const code of route.errors ?? []) errors.add(code);

  const bodyName =
    route.schemas?.body === undefined
      ? null
      : types.register(route.schemas.body, fn, 'Body', options);
  const queryName =
    route.schemas?.query === undefined
      ? null
      : types.register(route.schemas.query, fn, 'Query', options);
  const responseName =
    route.schemas?.response === undefined
      ? null
      : types.register(route.schemas.response, fn, 'Response', options);

  if (bodyName !== null) clientTypes.push(bodyName);
  if (queryName !== null) clientTypes.push(queryName);
  if (responseName !== null) clientTypes.push(responseName);

  const pathParameters = pathParametersOf(route.path);
  const wildcard = route.path.includes('*');
  const args: string[] = [];

  for (const parameter of pathParameters) args.push(`${parameter}: string`);
  if (wildcard) args.push('rest: string');
  if (bodyName !== null) args.push(`body: ${bodyName}`);
  if (queryName !== null) args.push(`query?: ${queryName}`);

  const pathExpression = pathExpressionOf(route.path);

  const callOptions: string[] = [];
  if (bodyName !== null) callOptions.push('body');
  if (queryName !== null) callOptions.push('query');

  const optionsArgument = callOptions.length === 0 ? '{}' : `{ ${callOptions.join(', ')} }`;
  const returnType = responseName ?? 'unknown';

  // AbortSignal — часть контракта клиента, а не «опция вызова»: фетчер
  // useQuery получает signal и обязан уметь отменить запрос. Аргумент
  // последний, поэтому существующие вызовы методов остаются валидными.
  args.push('requestOptions?: RequestOptions');

  methods.push(
    `  ${fn}(${args.join(', ')}): Promise<${returnType}> {\n` +
      `    return call<${returnType}>('${route.method}', ${pathExpression}, ${optionsArgument}, requestOptions);\n` +
      '  }',
  );
}

/**
 * JS-выражение пути без template literal: статика идёт через JSON.stringify,
 * поэтому кавычки/бэктик/`${}` в IR не становятся кодом.
 *
 * Сегменты разбираются по тем же правилам, что и в роутере: `:param` — только
 * целый сегмент, `x:y` — статика. Иначе клиент кодировал бы часть статики как
 * параметр и строил URL, которого сервер не знает.
 */
function pathExpressionOf(path: string): string {
  const parts: string[] = [];
  // Параметр — только в начале сегмента: `x:y` остаётся статикой, как в роутере.
  const pattern = /(^|\/):([A-Za-z0-9_]+)(?=\/|$)|\*/gu;
  let last = 0;

  for (const match of path.matchAll(pattern)) {
    const index = match.index + (match[1]?.length ?? 0);
    const literal = path.slice(last, index);

    if (literal !== '') parts.push(JSON.stringify(literal));

    if (match[2] !== undefined) {
      parts.push(`encodeURIComponent(${match[2]})`);
    } else {
      // Остаток пути кодируется по сегментам: слэши остаются слэшами.
      parts.push("rest.split('/').map(encodeURIComponent).join('/')");
    }

    last = match.index + match[0].length;
  }

  const tail = path.slice(last);
  if (tail !== '') parts.push(JSON.stringify(tail));

  return parts.length === 0 ? "''" : parts.join(' + ');
}

function renderClient(methods: string[], typeNames: string[]): string {
  const imports =
    typeNames.length === 0 ? '' : `import type { ${typeNames.join(', ')} } from './types.js';\n`;

  return `// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
${imports}import { ApiError, type ErrorResponse } from './errors.js';

export interface FetchLikeResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    /** Отмена запроса; совместимо с fetch(RequestInit.signal). */
    signal?: AbortSignal;
  },
) => Promise<FetchLikeResponse>;

/** Опции отдельного вызова: сигнал отмены (useQuery/useMutation передают его). */
export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ClientOptions {
  /** '' — относительные URL (браузер); в Node передайте абсолютный. */
  baseUrl?: string;
  fetch?: FetchLike;
  headers?: Record<string, string>;
  /** AbortSignal по умолчанию для всех запросов клиента. */
  signal?: AbortSignal;
}

export function createClient(options: ClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '';
  const fetchImpl: FetchLike =
    options.fetch ??
    ((input, init) => (globalThis as unknown as { fetch: FetchLike }).fetch(input, init));

  async function call<T>(
    method: string,
    path: string,
    callOptions: { query?: object | undefined; body?: unknown } = {},
    requestOptions: RequestOptions = {},
  ): Promise<T> {
    const search = new URLSearchParams();

    if (callOptions.query !== undefined) {
      for (const [key, value] of Object.entries(callOptions.query)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) search.append(key, String(item));
        } else {
          search.append(key, String(value));
        }
      }
    }

    const queryString = search.toString();
    const url = \`\${baseUrl}\${path}\${queryString === '' ? '' : \`?\${queryString}\`}\`;

    const headers: Record<string, string> = { ...options.headers };
    let payload: string | undefined;

    if (callOptions.body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(callOptions.body);
    }

    // signal вызова важнее дефолтного: компонент отменяет конкретный запрос.
    const signal = requestOptions.signal ?? options.signal;
    const init: {
      method: string;
      headers: Record<string, string>;
      body?: string;
      signal?: AbortSignal;
    } = { method, headers };

    if (payload !== undefined) init.body = payload;
    if (signal !== undefined) init.signal = signal;

    const response = await fetchImpl(url, init);
    const text = await response.text();

    if (!response.ok) {
      let body: ErrorResponse | null = null;

      try {
        body = text === '' ? null : (JSON.parse(text) as ErrorResponse);
      } catch {
        body = null;
      }

      throw new ApiError(response.status, body);
    }

    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
${methods.join(',\n')}
  };
}

export type ApiClient = ReturnType<typeof createClient>;
`;
}

// --- errors ----------------------------------------------------------------

function renderErrors(codes: string[]): string {
  const union = codes.map((code) => `  | ${JSON.stringify(code)}`).join('\n');

  return `// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
export interface ErrorResponse {
  readonly ok: false;
  readonly error: string;
  readonly code: string;
  readonly requestId: string;
  readonly issues?: unknown[];
}

export type ApiErrorCode =
${union};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string;
  readonly issues?: unknown[];

  constructor(status: number, body: ErrorResponse | null) {
    super(body === null ? \`HTTP \${String(status)}\` : body.error);
    this.name = 'ApiError';
    this.status = status;
    this.code = body === null ? 'internal_error' : body.code;
    this.requestId = body === null ? '' : body.requestId;
    if (body?.issues !== undefined) this.issues = body.issues;
  }
}
`;
}

// --- WebSocket -------------------------------------------------------------

function collectWebSocket(
  route: RouteInfo,
  options: ClientOptions,
  types: TypeRegistry,
  wsTypes: string[],
  wsBlocks: string[],
  wsNames: Map<string, string>,
): void {
  const messages = route.messages;
  if (messages === undefined) return;

  const fn = camel(operationIdOf(route.method, route.path));
  const functionName = `connect${pascal(fn)}`;
  const owner = wsNames.get(functionName);

  if (owner !== undefined) {
    throw new TypeError(
      `Клиент: имя функции ${functionName} занято ${owner} и ${route.method} ${route.path}`,
    );
  }
  wsNames.set(functionName, `${route.method} ${route.path}`);

  const inboundName =
    messages.inbound === undefined
      ? null
      : types.register(messages.inbound, fn, 'Inbound', options);
  const outboundName =
    messages.outbound === undefined
      ? null
      : types.register(messages.outbound, fn, 'Outbound', options);

  if (inboundName === null && outboundName === null) return;

  const handlerType = outboundName ?? 'string';
  const sendType = inboundName ?? 'string';

  if (inboundName !== null) wsTypes.push(inboundName);
  if (outboundName !== null) wsTypes.push(outboundName);

  wsBlocks.push(
    `export function connect${pascal(fn)}(\n` +
      `  url: string,\n` +
      `  factory: (url: string) => WebSocketLike,\n` +
      `  handlers: { onMessage: (message: ${handlerType}) => void; onClose?: (code: number, reason: string) => void },\n` +
      `): { send: (message: ${sendType}) => void; close: (code?: number, reason?: string) => void } {\n` +
      `  const socket = factory(url);\n` +
      `  socket.onMessage((data) => {\n` +
      `    let message: unknown;\n` +
      `    try {\n` +
      `      message = typeof data === 'string' ? JSON.parse(data) : data;\n` +
      `    } catch {\n` +
      `      // 1007: invalid frame payload data — невалидный JSON не должен\n` +
      `      // уходить исключением в чужой onMessage.\n` +
      `      handlers.onClose?.(1007, 'invalid payload');\n` +
      `      return;\n` +
      `    }\n` +
      `    handlers.onMessage(message as ${handlerType});\n` +
      `  });\n` +
      `  socket.onClose((code, reason) => { handlers.onClose?.(code, reason); });\n` +
      `  return {\n` +
      `    send(message: ${sendType}): void {\n` +
      `      socket.send(typeof message === 'string' ? message : JSON.stringify(message));\n` +
      `    },\n` +
      `    close(code?: number, reason?: string): void {\n` +
      `      socket.close(code, reason);\n` +
      `    },\n` +
      `  };\n` +
      `}`,
  );
}

function renderWebSocket(wsTypes: string[], wsBlocks: string[]): string {
  const imports =
    wsTypes.length === 0 ? '' : `import type { ${wsTypes.join(', ')} } from './types.js';\n`;

  return `// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
${imports}
export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onMessage(handler: (data: string | unknown) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
}

${wsBlocks.join('\n\n')}
`;
}

// --- types -----------------------------------------------------------------

class TypeRegistry {
  readonly #byJson = new Map<string, string>();
  readonly #byName = new Map<string, string>();
  readonly #blocks: string[] = [];
  readonly #names: string[] = [];

  register(schema: StandardSchemaV1, fn: string, suffix: string, options: ClientOptions): string {
    const json = options.toJsonSchema(schema);
    if (json === null) {
      throw new TypeError(`Клиент: схема ${fn}${suffix} не умеет JSON Schema`);
    }

    // Ключ — канонический JSON: порядок ключей от toJsonSchema не должен
    // плодить коллизии имён типов у схем с одинаковым смыслом.
    const key = canonicalJson(json);
    const existing = this.#byJson.get(key);
    if (existing !== undefined) return existing;

    const name = `${pascal(fn)}${suffix}`;
    const taken = this.#byName.get(name);

    if (taken !== undefined && taken !== key) {
      throw new TypeError(`Клиент: имя типа ${name} занято другой схемой`);
    }

    this.#byJson.set(key, name);
    this.#byName.set(name, key);
    this.#names.push(name);
    this.#blocks.push(renderTypeBlock(name, json));

    return name;
  }

  names(): string[] {
    return this.#names;
  }

  render(): string {
    return `// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
${this.#blocks.join('\n\n')}
`;
  }
}

function renderTypeBlock(name: string, json: JsonSchema): string {
  if (json.type !== 'object' || !isRecord(json.properties)) {
    return `export type ${name} = ${tsType(json)};`;
  }

  return renderInterface(name, json);
}

function renderInterface(name: string, json: JsonSchema): string {
  const properties = json.properties as Record<string, JsonSchema>;
  const required = new Set(Array.isArray(json.required) ? (json.required as string[]) : []);
  const lines: string[] = [];

  for (const [key, schema] of Object.entries(properties)) {
    const optional = !required.has(key) || schema.default !== undefined;
    lines.push(`  ${propertyKey(key)}${optional ? '?' : ''}: ${tsType(schema)};`);
  }

  return `export interface ${name} {\n${lines.join('\n')}\n}`;
}

function tsType(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) {
    return (schema.enum as unknown[]).map((value) => JSON.stringify(value)).join(' | ');
  }

  // JSON Schema union: anyOf/oneOf, а не только type-массив.
  const union = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;

  if (union !== undefined) {
    return [...new Set(union.map((item) => tsType(item as JsonSchema)))].join(' | ');
  }

  const type = schema.type;

  if (Array.isArray(type)) {
    return [...new Set((type as string[]).map((item) => tsType({ ...schema, type: item })))].join(
      ' | ',
    );
  }

  switch (type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const item = tsType(isRecord(schema.items) ? schema.items : {});
      // (string | number)[] вместо string | number[] — иначе union
      // применяется к массиву, а не к элементам.
      return item.includes(' | ') ? `(${item})[]` : `${item}[]`;
    }
    case 'object':
      return isRecord(schema.properties) ? renderObjectLiteral(schema) : 'Record<string, unknown>';
    default:
      return 'unknown';
  }
}

function renderObjectLiteral(json: JsonSchema): string {
  const properties = json.properties as Record<string, JsonSchema>;
  const required = new Set(Array.isArray(json.required) ? (json.required as string[]) : []);
  const members: string[] = [];

  for (const [key, schema] of Object.entries(properties)) {
    const optional = !required.has(key) || schema.default !== undefined;
    members.push(`${propertyKey(key)}${optional ? '?' : ''}: ${tsType(schema)}`);
  }

  return `{ ${members.join('; ')} }`;
}

function propertyKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? key : JSON.stringify(key);
}

// --- helpers ---------------------------------------------------------------

/** Сегменты пути без пустых: совпадает с `segments()` роутера. */
function routeSegments(path: string): string[] {
  return path.split('/').filter((segment) => segment.length > 0);
}

/** Имя сегмента-параметра или null: `x:y` — статика, как в роутере. */
function pathParameterName(segment: string): string | null {
  if (!segment.startsWith(':')) return null;

  const name = segment.slice(1);
  return /^[A-Za-z0-9_]+$/u.test(name) ? name : null;
}

function pathParametersOf(path: string): string[] {
  // Одинаковые имена в разных сегментах (/a/:id/:id) — один аргумент,
  // иначе сгенерированный метод содержит дубли параметров и не компилируется.
  return [
    ...new Set(
      routeSegments(path)
        .map(pathParameterName)
        .filter((name): name is string => name !== null),
    ),
  ];
}

/** Стабильный JSON: рекурсивно сортирует ключи объектов. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;

  if (isRecord(value)) {
    const members = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${members.join(',')}}`;
  }

  return JSON.stringify(value);
}

function pascal(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function camel(value: string): string {
  const result = pascal(value);
  return result.charAt(0).toLowerCase() + result.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
