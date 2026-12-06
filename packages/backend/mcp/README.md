# @angarika/backend-mcp

MCP server from the Angarika IR: `tools/list` and `tools/call` through
`app.handle`, JSON-RPC over stdio, `readOnlyHint`, and the same guards as
regular requests.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-mcp
```

## Example

```ts
import { createApp } from '@angarika/backend-core';
import { createMcpServer, serveStdio } from '@angarika/backend-mcp';

const app = createApp();
app.get('/health', {
  description: 'Service health check',
  handler: () => ({ ok: true }),
});

const server = createMcpServer(app, {
  name: 'my-service',
  version: '1.0.0',
});

serveStdio(server);
```

Docs: https://angarika.ru

MIT © Angarika contributors
