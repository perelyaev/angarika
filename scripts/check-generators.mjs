#!/usr/bin/env node
/**
 * Контракт генераторов: OpenAPI, MCP и клиент строятся из одного IR и не
 * должны расходиться по набору операций, именам и WS-фильтрации.
 *
 * Проверка идёт по собранным dist-пакетам (после `pnpm build`) и не требует
 * запуска сервера. Wildcard-роуты — осознанное исключение в MCP (инструмент
 * без аргументов, который всегда уходит в 404, не нужен) и не исключение в
 * OpenAPI/клиенте.
 */

import { createApp, operationIdOf } from '../packages/backend/core/dist/index.js';
import { generateClient } from '../packages/backend/client/dist/index.js';
import { generateTools } from '../packages/backend/mcp/dist/index.js';
import { generateOpenApi } from '../packages/backend/openapi/dist/index.js';

const problems = [];
const fail = (message) => problems.push(message);

const messageSchema = {
  '~standard': { version: 1, vendor: 'contract', validate: (value) => ({ value }) },
};

const app = createApp()
  .get('/users', () => ({}))
  .get('/users/:id', () => ({}))
  .post('/users', () => ({}))
  .get('/files/*', () => ({}))
  .ws('/chat', {
    messages: { inbound: messageSchema, outbound: messageSchema },
    handler: () => undefined,
  });

const routes = app.routes();
const http = routes.filter((route) => route.method !== 'WS');
const plain = http.filter((route) => !route.path.includes('*'));
const wildcard = http.filter((route) => route.path.includes('*'));

const toJsonSchema = (schema) =>
  schema === messageSchema ? { type: 'object', properties: { text: { type: 'string' } } } : null;
const spec = generateOpenApi(routes, {
  info: { title: 'contract', version: '1.0.0' },
  toJsonSchema,
});
const tools = generateTools(routes, { toJsonSchema, mutations: true });
const files = generateClient(routes, { toJsonSchema });
const client = files['client.ts'] ?? '';
const ws = files['ws.ts'] ?? '';

const idOf = (route) => operationIdOf(route.method, route.path);
const expectedIds = http.map(idOf).sort();
const openapiIds = [];

for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (typeof operation !== 'object' || operation === null) continue;
    if (method === 'ws') fail(`OpenAPI: WS попал в paths как метод ${path}`);
    const id = operation.operationId;
    if (typeof id !== 'string') fail(`OpenAPI: у ${method.toUpperCase()} ${path} нет operationId`);
    else openapiIds.push(id);
  }
}

const sortedOpenApi = [...openapiIds].sort();
if (JSON.stringify(sortedOpenApi) !== JSON.stringify(expectedIds)) {
  fail(
    `OpenAPI: набор операций разошёлся с IR\n  IR:   ${expectedIds.join(', ')}\n  spec: ${sortedOpenApi.join(', ')}`,
  );
}

const expectedTools = plain.map(idOf).sort();
const toolNames = tools.map((tool) => tool.name).sort();
if (JSON.stringify(toolNames) !== JSON.stringify(expectedTools)) {
  fail(
    `MCP: набор инструментов разошёлся с IR (wildcard исключён)\n  ожидалось: ${expectedTools.join(', ')}\n  получено:  ${toolNames.join(', ')}`,
  );
}

const camel = (value) =>
  value
    .split(/[^A-Za-z0-9]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
    .replace(/^./u, (first) => first.toLowerCase());

for (const route of http) {
  const name = camel(idOf(route));

  if (!client.includes(`  ${name}(`)) {
    fail(`клиент: нет метода ${name} для ${route.method} ${route.path}`);
  }
}

const calls = (client.match(/return call</gu) ?? []).length;
if (calls !== http.length) {
  fail(`клиент: вызовов call< ${String(calls)}, HTTP-роутов ${String(http.length)}`);
}

for (const route of http) {
  const parameters = route.path
    .split('/')
    .filter((segment) => segment.startsWith(':'))
    .map((segment) => segment.slice(1));

  for (const parameter of parameters) {
    if (!client.includes(`encodeURIComponent(${parameter})`)) {
      fail(`клиент: параметр ${parameter} не кодируется для ${route.method} ${route.path}`);
    }
  }
}

if (wildcard.length > 0) {
  if (!client.includes("rest.split('/').map(encodeURIComponent).join('/')")) {
    fail('клиент: wildcard-роут не использует rest-параметр');
  }
}

const paths = Object.keys(spec.paths);
if (paths.some((path) => path.includes('chat'))) fail('OpenAPI: WS-путь /chat попал в spec');
if (toolNames.some((name) => name.includes('chat'))) fail('MCP: WS-роут попал в tools');
if (!/connect\w*Chat/u.test(ws)) fail('клиент: в ws.ts нет подключения /chat');
if (/connect\w*Chat/u.test(client)) fail('клиент: WS-подключение попало в HTTP-клиент');

if (problems.length > 0) {
  console.error(`generators: найдено проблем — ${String(problems.length)}`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `generators: OK — HTTP ${String(http.length)} (wildcard ${String(wildcard.length)}), WS ${String(
      routes.length - http.length,
    )}; OpenAPI ${String(sortedOpenApi.length)}, MCP ${String(toolNames.length)}, клиент ${String(calls)}`,
  );
}
