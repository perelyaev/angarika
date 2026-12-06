import { createInterface } from 'node:readline';
import { VERSION } from '@angarika/backend-core';
import type { App, RawBody } from '@angarika/backend-core';
import { errorResponse, isRecord, isRequest, RpcError } from './jsonrpc.js';
import { generateTools, type JsonSchema, type McpOptions, type ToolDefinition } from './tools.js';

/**
 * Единственная версия протокола, которую мы объявляем. По спеке сервер
 * отвечает своей версией, если клиентская ему неизвестна — то есть всегда
 * наша (других мы не поддерживаем).
 */
export const MCP_PROTOCOL_VERSION = '2024-11-05';

export interface McpServerOptions extends McpOptions {
  /** Bearer для app.handle(): та же авторизация, что у обычного клиента. */
  authToken?: string;
  name?: string;
  version?: string;
  /**
   * Максимальный размер JSON-RPC ответа в байтах. Превышение — ошибка
   * операции (-32001), не усечение. По умолчанию 64 КиБ.
   */
  maxResponseBytes?: number;
}

const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;

export interface McpServer {
  tools: ToolDefinition[];
  /** null — это notification: ответ не отправляется. */
  handle(message: unknown): Promise<Record<string, unknown> | null>;
}

export function createMcpServer(app: App, options: McpServerOptions): McpServer {
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new RangeError('MCP: maxResponseBytes должен быть положительным целым');
  }

  const tools = generateTools(app.routes(), options);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  return {
    tools,

    async handle(message: unknown): Promise<Record<string, unknown> | null> {
      if (!isRequest(message)) {
        return errorResponse(null, -32600, 'Invalid Request');
      }

      const notification = message.id === undefined;

      try {
        const result = await dispatch(message.method, message.params);
        if (notification) return null;

        const response = { jsonrpc: '2.0', id: message.id ?? null, result };
        const bytes = Buffer.byteLength(JSON.stringify(response), 'utf8');

        if (bytes > maxResponseBytes) {
          // Не усекаем JSON: обрезанный ответ клиент примет за полный.
          return errorResponse(
            message.id ?? null,
            -32001,
            `MCP: ответ ${String(bytes)} байт превышает лимит ${String(maxResponseBytes)} байт`,
          );
        }

        return response;
      } catch (error) {
        if (notification) return null;

        const id = message.id ?? null;
        if (error instanceof RpcError) {
          return errorResponse(id, error.code, error.message);
        }
        return errorResponse(id, -32603, 'Internal error');
      }
    },
  };

  async function dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return initialize();

      case 'tools/list':
        return {
          tools: tools.map((tool) => {
            const item: Record<string, unknown> = {
              name: tool.name,
              inputSchema: tool.inputSchema,
              // MCP-аннотация: агент видит, что инструмент ничего не меняет.
              annotations: { readOnlyHint: !tool.mutating },
            };
            if (tool.description !== undefined) item.description = tool.description;
            return item;
          }),
        };

      case 'tools/call':
        return callTool(params);

      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  function initialize(): Record<string, unknown> {
    return {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: {
        name: options.name ?? 'angarika',
        version: options.version ?? VERSION,
      },
    };
  }

  async function callTool(params: unknown): Promise<Record<string, unknown>> {
    if (!isRecord(params) || typeof params.name !== 'string') {
      throw new RpcError(-32602, 'tools/call: нет имени инструмента');
    }

    const tool = byName.get(params.name);
    if (tool === undefined) {
      throw new RpcError(-32602, `Unknown tool: ${params.name}`);
    }

    const args = isRecord(params.arguments) ? params.arguments : {};

    return invoke(tool, args);
  }

  /**
   * Вызов — через app.handle(): middleware, guards, валидация и словарь
   * работают ровно как у HTTP-клиента. Отдельной «безопасности MCP» нет.
   */
  async function invoke(
    tool: ToolDefinition,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { url, rest } = buildRequest(tool, args);
    const write = tool.method === 'POST' || tool.method === 'PUT' || tool.method === 'PATCH';

    const headers: Record<string, string> = {};
    // Без Content-Type наш парсер тела не распознает JSON — тело «пропадёт».
    if (write) headers['content-type'] = 'application/json';
    if (options.authToken !== undefined) headers.authorization = `Bearer ${options.authToken}`;

    const request = new Request(url, {
      method: tool.method,
      headers,
      ...(write ? { body: JSON.stringify(rest) } : {}),
    });

    const raw = await app.handle(request, { channel: 'mcp' });
    const text = await bodyText(raw.body);

    return {
      content: [{ type: 'text', text }],
      isError: raw.status >= 400,
    };
  }
}

/**
 * Path-параметры подставляются с encodeURIComponent — как это делает
 * настоящий fetch-клиент. Отсутствие обязательного параметра — -32602
 * до построения Request, а не «undefined» в URL.
 */
function buildRequest(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): { url: string; rest: Record<string, unknown> } {
  const used = new Set<string>();

  const path = tool.path.replace(/:([A-Za-z0-9_]+)/gu, (_match, name: string) => {
    const value = args[name];
    if (value === undefined || value === null) {
      throw new RpcError(-32602, `tool ${tool.name}: нет обязательного параметра ${name}`);
    }
    used.add(name);
    return encodeURIComponent(stringifyValue(value));
  });

  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!used.has(key)) rest[key] = value;
  }

  const read = tool.method === 'GET' || tool.method === 'HEAD' || tool.method === 'DELETE';
  const query = new URLSearchParams();

  if (read) {
    for (const [key, value] of Object.entries(rest)) {
      if (Array.isArray(value)) {
        for (const item of value) query.append(key, stringifyValue(item));
      } else {
        query.append(key, stringifyValue(value));
      }
    }
  }

  const search = query.toString();

  return { url: `http://mcp.local${path}${search === '' ? '' : `?${search}`}`, rest };
}

/** Скаляр — как есть, объект — JSON: иначе String() даст "[object Object]". */
function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }

  return JSON.stringify(value);
}

async function bodyText(body: RawBody): Promise<string> {
  if (body === null) return '';
  if (typeof body === 'string') return body;

  if (body instanceof Uint8Array) return binaryText(body);

  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return binaryText(concat(chunks));
}

/** Бинарный ответ — base64 с пояснением: молчаливая UTF-8-порча недопустима. */
function binaryText(bytes: Uint8Array): string {
  return `[бинарный ответ, ${String(bytes.byteLength)} байт, base64]\n${Buffer.from(bytes).toString('base64')}`;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((size, chunk) => size + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
}

/** stdio-транспорт: построчный JSON-RPC, notifications без ответа. */
export function serveStdio(server: McpServer): void {
  const lines = createInterface({ input: process.stdin });

  lines.on('line', (line) => {
    void (async () => {
      let message: unknown;

      try {
        message = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify(errorResponse(null, -32700, 'Parse error'))}\n`);
        return;
      }

      const response = await server.handle(message);
      if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
    })();
  });
}

export type { JsonSchema };
