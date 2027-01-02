# Quick start

Angarika is a contract-first TypeScript framework for **APIs and full-stack web
apps**. Describe a route once and get validation, OpenAPI, a typed client and an
MCP server from the same IR. UI, rendering, admin and data are optional layers
connected through explicit ports for storage, queues, mail, and WebSockets.
Node.js **24+** is required.

## Scaffold or install

```bash
npm create angarika@latest my-app
cd my-app
npm install
npm run dev
```

Manual install:

```bash
npm i @angarika/core @angarika/node zod @angarika/sqlite @angarika/websocket
```

## Minimal app

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

const server = serve(app, { port: 3000 });
await server.ready();
```

`serve()` uses the fast path by default. Pass `richRequest: true` when you need
the full Fetch `Request` (`clone`, `signal`, streaming body). Both modes
canonicalize the request target with the same URL parser.

## Routes and validation

Schemas use **Standard Schema V1**, so zod, valibot, arktype, and superstruct
work without adapters:

```ts
import { z } from 'zod';

app.post('/users', {
  body: z.object({ email: z.email(), age: z.number().min(18) }),
  handler: (ctx) => ({ created: ctx.body.email }),
});
```

Validation runs after middleware and before the handler. A failed schema
returns `400` with `issues` and `requestId`. Path parameters are decoded once
(`/u/john%20doe` → `john doe`); the wildcard `*` stays raw. A known path with
an unsupported method returns `405` with `Allow`.

## Context

```ts
app.get('/me', (ctx) => ({
  ip: ctx.ip, // trusted proxy chain is validated
  host: ctx.host, // untrusted Host header, never used for routing
  query: ctx.query.get('tab'),
  requestId: ctx.requestId,
}));
```

Set `publicOrigin` when you need absolute links or redirects:

```ts
serve(app, { publicOrigin: 'https://api.example.com' });
// ctx.request.url → https://api.example.com/me
```

`ctx.query` is the raw `URLSearchParams`. When a route declares a `query`
schema, read the validated object from `ctx.input.query` (and `body` from
`ctx.body`, `headers` from `ctx.input.headers`).

## Storage

`StoragePort` is async and JSON-based; swap memory for SQLite without changing
call sites:

```ts
import { mkdirSync } from 'node:fs';
import { createStorage } from '@angarika/sqlite';

mkdirSync('data', { recursive: true }); // SQLite не создаёт каталог сам
const storage = createStorage({ path: 'data/app.db' });
await storage.set('session', { userId: 'u1' }, { ttlMs: 60_000 });
```

## WebSockets

```ts
import { websocket } from '@angarika/websocket';

app.ws('/chat/:room', (socket, handshake) => {
  socket.onMessage((data) => socket.send(data));
});

serve(app, { port: 3000, ...websocket(app) });
```

For cookie-authenticated sockets configure
`ctx.webSocket({ allowedOrigins: ['https://app.example.com'] })`; a foreign or
missing Origin is rejected with `403` before the upgrade.

## Verification

```bash
pnpm install
pnpm verify   # build, guards, tarballs, format, lint, typecheck, tests
```

## Where to go next

- [Generated public API](./api-reference.generated.en.md)
- [Adapter matrix](./adapter-matrix.md)
- [Migration from 2.x](./migration-3.0.md)
- [WebSocket contract](./ws-contract.md)
