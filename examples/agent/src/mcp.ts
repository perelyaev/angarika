import { createMcpServer, serveStdio } from '@angarika/mcp';
import type { StandardSchemaV1 } from '@angarika/core';
import { z } from 'zod';
import { app } from './app.js';

/**
 * MCP-сервер из того же приложения: инструменты генерируются из IR маршрутов.
 *
 * Запуск: `npm run mcp` — процесс читает JSON-RPC из stdin и пишет в stdout.
 * Так его подключают к агенту (Claude Desktop, Cursor и любой MCP-клиент).
 *
 * `toJsonSchema` передаётся явно: ядро не знает про валидаторы, и для zod это
 * `z.toJSONSchema`. Тот же конвертер нужен генератору OpenAPI.
 */
const toJsonSchema = (schema: StandardSchemaV1): Record<string, unknown> | null =>
  z.toJSONSchema(schema as never);

const server = createMcpServer(app, {
  name: 'angarika-notes',
  version: '0.0.0',
  toJsonSchema,
  // По умолчанию MCP видит только чтение. Здесь включаем и мутации: пример
  // показывает полный набор инструментов.
  mutations: true,
});

// Инструменты видны в логе stderr: stdout занят JSON-RPC.
console.error(`MCP: ${String(server.tools.length)} инструментов`);
for (const tool of server.tools) console.error(`  - ${tool.name}`);

serveStdio(server);
