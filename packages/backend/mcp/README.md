# @angarika/backend-mcp

MCP-сервер из IR Angarika: `tools/list` и `tools/call` через `app.handle`,
JSON-RPC over stdio, `readOnlyHint` и guards как у обычных запросов.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-mcp
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { createMcpServer, serveStdio } from '@angarika/backend-mcp';

const app = createApp();
app.get('/health', {
  description: 'Проверка сервиса',
  handler: () => ({ ok: true }),
});

const server = createMcpServer(app, {
  name: 'my-service',
  version: '1.0.0',
});

serveStdio(server);
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
