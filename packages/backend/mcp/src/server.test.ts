import { describe, expect, it } from 'vitest';
import {
  createApp,
  requireAuth,
  requireRole,
  VERSION,
  type LoggerPort,
  type StandardSchemaV1,
} from '@angarika/backend-core';
import { createMcpServer, MCP_PROTOCOL_VERSION } from './server.js';
import type { JsonSchema } from './tools.js';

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

const userBody = schema({
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
});

const pageQuery = schema({
  type: 'object',
  properties: { page: { type: 'number' } },
  required: ['page'],
});

function makeApp(messages?: { unauthorized?: string }): ReturnType<typeof createApp> {
  return createApp({
    auth: {
      verify(token) {
        if (token === 'admin') return { id: 'u1', roles: ['admin'] };
        if (token === 'user') return { id: 'u2', roles: ['user'] };
        return null;
      },
    },
    ...(messages === undefined ? {} : { messages }),
  })
    .get('/users', {
      query: pageQuery,
      description: 'Список пользователей',
      handler: () => [{ name: 'Аня' }],
    })
    .get('/users/:id', (ctx) => ({ id: ctx.params.id }))
    .post('/users', {
      body: userBody,
      guards: [requireAuth(), requireRole('admin')],
      handler: (ctx) => ({ name: (ctx.body as { name: string }).name }),
    });
}

function call(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  return server.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

describe('createMcpServer', () => {
  it('initialize отвечает своей версией даже на чужую', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-01-01' },
    });

    expect((response?.result as Record<string, unknown>).protocolVersion).toBe(
      MCP_PROTOCOL_VERSION,
    );
    const result = response?.result as { serverInfo?: { version?: string } };
    expect(result.serverInfo?.version).toBe(VERSION);
  });

  it('notification (без id) не получает ответ', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await server.handle({ jsonrpc: '2.0', method: 'tools/list' });

    expect(response).toBeNull();
  });

  it('tools/list отдаёт имена инструментов и readOnlyHint', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = (
      response?.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }
    ).tools;

    expect(tools.map((tool) => tool.name)).toEqual(['get_users', 'get_users_id']);
    expect(tools[0]?.annotations?.readOnlyHint).toBe(true);
  });

  it('tools/call: чтение идёт через app.handle (200)', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await call(server, 'get_users', { page: 1 });
    const result = response?.result as { content: { text: string }[]; isError: boolean };

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? 'null')).toEqual([{ name: 'Аня' }]);
  });

  it('tools/call: отсутствует токен — 401 и текст словаря', async () => {
    const server = createMcpServer(makeApp({ unauthorized: 'Нужен вход' }), {
      toJsonSchema,
      mutations: true,
    });

    const response = await call(server, 'post_users', { name: 'Аня' });
    const result = response?.result as { content: { text: string }[]; isError: boolean };

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('Нужен вход');
  });

  it('tools/call: роль не та — 403', async () => {
    const server = createMcpServer(makeApp(), {
      toJsonSchema,
      mutations: true,
      authToken: 'user',
    });

    const response = await call(server, 'post_users', { name: 'Аня' });
    const result = response?.result as { isError: boolean; content: { text: string }[] };

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('forbidden');
  });

  it('tools/call: POST с токеном проходит валидацию (Content-Type выставлен)', async () => {
    const server = createMcpServer(makeApp(), {
      toJsonSchema,
      authToken: 'admin',
      mutations: true,
    });

    const response = await call(server, 'post_users', { name: 'Аня' });
    const result = response?.result as { isError: boolean; content: { text: string }[] };

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? 'null')).toEqual({ name: 'Аня' });
  });

  it('path-параметр кодируется: спецсимволы не ломают маршрут', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await call(server, 'get_users_id', { id: 'a/b' });
    const result = response?.result as { isError: boolean; content: { text: string }[] };

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]?.text ?? 'null')).toEqual({ id: 'a%2Fb' });
  });

  it('отсутствует обязательный path-параметр — -32602 до Request', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await call(server, 'get_users_id', {});
    const error = response?.error as { code: number; message: string };

    expect(error.code).toBe(-32602);
    expect(error.message).toContain('get_users_id');
  });

  it('tools/call пишет channel mcp в лог', async () => {
    const entries: { fields?: Record<string, unknown> }[] = [];
    const logger: LoggerPort = {
      debug: (): void => undefined,
      info: (_message: string, fields): void => {
        entries.push(fields === undefined ? {} : { fields: { ...fields } });
      },
      warn: (): void => undefined,
      error: (): void => undefined,
    };

    const app = createApp({ logger }).get('/ok', () => ({ ok: true }));
    const server = createMcpServer(app, { toJsonSchema });

    await call(server, 'get_ok', {});

    expect(entries[0]?.fields?.channel).toBe('mcp');
  });

  it('неизвестный инструмент — -32602', async () => {
    const server = createMcpServer(makeApp(), { toJsonSchema });

    const response = await call(server, 'nope', {});

    expect((response?.error as { code: number }).code).toBe(-32602);
  });

  it('ответ больше maxResponseBytes — ошибка -32001, не усечение', async () => {
    const app = createApp().get('/big', () => ({ text: 'x'.repeat(500) }));
    const server = createMcpServer(app, { toJsonSchema, maxResponseBytes: 100 });
    const response = await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_big', arguments: {} },
    });

    expect((response?.error as { code: number }).code).toBe(-32001);
    expect((response?.error as { message: string }).message).toMatch(/превышает лимит 100/u);
    expect(response).not.toHaveProperty('result');
  });

  it('maxResponseBytes валидируется', () => {
    expect(() => createMcpServer(makeApp(), { toJsonSchema, maxResponseBytes: 0 })).toThrow(
      RangeError,
    );
  });
});
