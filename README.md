# Angarika

[![CI](https://github.com/perelyaev/angarika/actions/workflows/ci.yml/badge.svg)](https://github.com/perelyaev/angarika/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@angarika/core.svg)](https://www.npmjs.com/package/@angarika/core)

**English** | [Русский](./README.ru.md)

An open-source TypeScript framework for **contract-first APIs and full-stack web
apps**. Describe a route once and get validation, OpenAPI, a typed client and an
MCP server from the same IR. The core stays dependency-free; validation speaks
Standard Schema, while UI, rendering, admin and data are optional layers
connected through explicit ports.

Website: **https://angarika.ru** · Demo: **https://demo.angarika.ru** ·
Repository: **https://github.com/perelyaev/angarika**

New here? Start with the [English quick start](./docs/quick-start.en.md) or the
[documentation](https://angarika.ru/docs).

[Examples](./examples/README.md) · [Documentation map](./docs/README.md) ·
[Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) ·
[Code of conduct](./CODE_OF_CONDUCT.md)

Public API entry points: [docs/api-reference.md](./docs/api-reference.md) ·
adapter guarantees: [docs/adapter-matrix.md](./docs/adapter-matrix.md)
Migration guides: [docs/migration-3.0.md](./docs/migration-3.0.md) ·
[docs/migration-4.0.md](./docs/migration-4.0.md)

![Angarika contact form: schema validation, email via SmtpMail](docs/assets/demo.png)

## Why Angarika

- **Schema-first, zero deps in the core.** Define a route contract once and get
  validation, OpenAPI, a typed client, and an MCP server from the same IR. The
  core and transports have no runtime dependencies; optional packages declare
  theirs (render: `marked`/`highlight.js`, CLI: `tsx`).
- **Full-stack without a UI lock-in.** Server rendering, pages, blocks/islands
  and a ready admin are optional official packages, not requirements of the
  core. Start with an API, add only the layers your application needs.
- **Ports, not frameworks.** `StoragePort`, `QueuePort`, `BrokerPort`,
  `ValidatorPort` — swap memory for SQLite, or bring your own adapter, without
  touching application code.
- **Fast by default.** The Node adapter uses a lightweight request path by
  default; opt into a full `Request` with `richRequest: true` when you need
  `clone()`, `signal`, or a body stream.
- **Benchmarks live in the repo.** Performance decisions are backed by numbers
  in `docs/bench-*.md` — including optimizations that were rejected by their
  own measurements.

## Quick start

```bash
npm create angarika@latest my-app
cd my-app
npm install
npm run dev
```

Project CLI — route IR, `make:*`, `generate:*`, `doctor`, `dev`/`build`/`start`:
see [docs/cli.md](docs/cli.md) (`@angarika/cli`).

Or wire it manually:

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

const server = serve(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => process.exit(result === 'drained' ? 0 : 1));
});
```

## Packages

| Package               | What it does                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `@angarika/core`      | App, router, context, validation, CORS, rate-limit, Prometheus metrics; no `node:*` imports   |
| `@angarika/node`      | `node:http` adapter, static files with Range/ETag, graceful shutdown, fast mode by default    |
| `@angarika/websocket` | WebSocket transport for Node (`ws`)                                                           |
| `@angarika/auth`      | JWT HS256, `AuthPort`, `requireAuth`/`requireRole` guards                                     |
| `@angarika/openapi`   | OpenAPI 3.1 generator from IR                                                                 |
| `@angarika/mcp`       | MCP tools from IR: JSON-RPC over stdio                                                        |
| `@angarika/hub`       | Rooms, broadcast, history/replay over `StoragePort`                                           |
| `@angarika/blocks`    | PageDocument block contract, registry, validation and React adapter in `./react`              |
| `@angarika/client`    | Typed client generator from IR                                                                |
| `@angarika/react`     | React hooks: provider, `useQuery`, `useMutation`, `useSubscription` with AbortSignal          |
| `@angarika/ui`        | React UI kit: accessible components, CSS tokens, zero runtime dependencies                    |
| `@angarika/render`    | SSR pages: `createPageHandler`, layouts, markdown, esbuild build                              |
| `@angarika/approuter` | Scanner for `src/app`: page/layout/route conventions into IR, diagnostics                     |
| `@angarika/islands`   | Server data-island markup and client loader that mounts registered islands                    |
| `@angarika/html`      | Framework-free `html` template with escaping and explicit `raw()`                             |
| `@angarika/pwa`       | PWA manifest, service worker and offline mutation queue                                       |
| `@angarika/testing`   | `MemoryTransport` + contract suites for storage, rate-limit and queue                         |
| `@angarika/mail`      | `MailPort` and SMTP submission client                                                         |
| `@angarika/db`        | `StoragePort`, `QueuePort`, memory adapters, migrations; `./feature` for queue-worker binding |
| `@angarika/sqlite`    | SQLite adapters on `node:sqlite`: queue, KV storage, migrations                               |
| `@angarika/redis`     | Redis adapters: KV storage, atomic rate limit and queue with DLQ, node-redis/ioredis          |
| `@angarika/postgres`  | PostgreSQL `StoragePort` adapter over `pg.Pool`/PGlite (no driver dependency)                 |
| `@angarika/settings`  | Typed non-secret runtime settings: Standard Schema, versions, SQLite/memory stores            |
| `@angarika/admin`     | Admin API contract and server feature: owner sessions, CSRF, commands, manifest, audit        |
| `@angarika/console`   | Prebuilt static React SPA for the local Admin API console                                     |
| `create-angarika`     | Project scaffolder (`npm create angarika`)                                                    |
| `@angarika/cli`       | `angarika` CLI: IR, `make:*`, `generate:*`, `add render` / `add pwa`, doctor, dev/build/start |

The release pipeline has **27** packages: 26 under `@angarika/*` plus
`create-angarika`, which is unscoped.

## Routes and validation

Schemas use **Standard Schema V1**, so zod, valibot, arktype, and superstruct
work without per-library adapters:

```ts
import { z } from 'zod';

app.post('/users', {
  body: z.object({ email: z.email(), age: z.number().min(18) }),
  handler: (ctx) => {
    // ctx.body is already validated and typed from the schema
  },
});
```

Validation runs after middleware and before the handler: auth can return 401
before a body is parsed, and the handler never sees invalid input. A failed
schema returns 400 with `issues` and `requestId` in the shared error shape.

Path parameters are decoded once: `/u/john%20doe` gives `john doe`, and
malformed percent-encoding is a 400 rather than a 500 from `decodeURIComponent`
in user code. The wildcard `*` stays raw (decoding `%2F` would create path
segments); decode it yourself only after checking the root boundary.

`queryArrays` declares repeated query parameters:

```ts
app.get('/users', {
  query: z.object({ ids: z.array(z.string()) }),
  queryArrays: ['ids'],
  handler: (ctx) => ctx.input.query.ids, // ?ids=1&ids=2 → ['1','2']
});
```

Scalar duplicates keep the last value (`?a=1&a=2` → `'2'`), matching the old
behavior. `queryArrays` is the single array-query mechanism; future inference
from IR should fill this field rather than introduce a second format.

A known path with an unsupported method returns `405` with an `Allow` header;
guards are not executed for 405. Unknown paths keep returning `404`.

## One IR, many artifacts

`app.routes()` returns paths, methods, and schemas without a running server.
The same IR feeds OpenAPI, the typed client, MCP tools, and admin UIs.

```ts
import { generateOpenApi } from '@angarika/openapi';
import { generateClient, writeClient } from '@angarika/client';
import { z } from 'zod';

const spec = generateOpenApi(app.routes(), {
  info: { title: 'Angarika API', version: '1.0.0' },
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});
await writeClient(files, './frontend/api/generated');
```

The generated client is self-contained: `client.ts`, `types.ts`, `errors.ts`,
and `ws.ts` live in your project with no runtime package. A byte-for-byte CI
gate regenerates the demo artifacts from the current IR.

### Frontend adapters

`@angarika/react` adds a provider plus `useQuery`,
`useMutation` and `useSubscription` on top of the generated client. Every
fetcher and mutator receives an `AbortSignal`; unmount, deps change and refetch
cancel the stale request, and WS subscriptions close the socket on unmount.
The package is peer-only — the backend never depends on React.

```tsx
import { AngarikaProvider, useQuery } from '@angarika/react';
import { createClient } from './api/generated/client.js';

const client = createClient({ baseUrl: '/api' });

function Users() {
  const { data, isLoading } = useQuery((signal) => client.getUsers(undefined, { signal }));
  return isLoading ? (
    <p>Loading…</p>
  ) : (
    <ul>
      {data?.map((user) => (
        <li key={user.id}>{user.name}</li>
      ))}
    </ul>
  );
}

<AngarikaProvider client={client}>
  <Users />
</AngarikaProvider>;
```

`angarika add render` scaffolds a separate `web/` package (Vite + React dev
proxy to the backend) without touching the backend `package.json`.
`angarika add ui` copies an Angarika UI component set (Button, Input, Card,
Alert, Badge, Skeleton, Spinner, Dialog, Dropdown, Toast, Form and tokens)
into `web/` — no extra
dependencies, plain CSS variables.
Details and SSR notes: [`docs/frontend.md`](docs/frontend.md).

`angarika add pwa` adds level-A PWA routes (`src/pwa.ts`: manifest, service
worker, `/offline`, icons and `/pwa-register.js`), `pwa/` assets and a
`pwa:check` smoke script; it adds `@angarika/pwa` and wires `registerPwa(app)`
into the standard `src/app.ts` starter. Run `npm install && npm run pwa:check`
after adding the manifest link and `/pwa-register.js` script to your HTML layout.
Details: [`docs/cli.md`](docs/cli.md#add-pwa).

### Server-rendered pages

`@angarika/render` renders `app/**/page.tsx` and `app/**/page.md` to HTML
on the server: `data(ctx)` returns props, `validate` checks params/query, an
optional `layout.tsx` chain wraps the page, and React stays a peer dependency.
The CLI compiles TSX with esbuild and markdown with `marked` into
`.angarika/pages`; the runtime only imports compiled ESM. Cache, layouts,
markdown rules, timeouts, response codes and the `app.get('/*', handler)`
mounting rule are in [`docs/page-render.md`](docs/page-render.md).

```tsx
// app/products/[id]/page.tsx
export default function Page({ name }: { name: string }) {
  return <h1>{name}</h1>;
}

export const data = async (ctx) => ({ name: await loadName(ctx.params.id) });
```

## Storage

`StoragePort` is async by contract, so a remote adapter does not change call
sites. Values are JSON-compatible; the adapter serializes them.

```ts
import { createMemoryStorage } from '@angarika/db';
import { createStorage } from '@angarika/sqlite';

const memory = createMemoryStorage();
const sqlite = createStorage({ path: './data/app.sqlite' });

await sqlite.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
```

Both adapters pass the same `describeStorageContract` suite from
`@angarika/testing`. SQLite uses WAL and `busy_timeout`, supports TTL
and `sweep()`, and scans `keys(prefix)` by range rather than `LIKE`.

JSON round-trip is an explicit adapter contract: `Date` becomes a string,
`Map`/`Set`/class instances lose their prototype, `undefined` fields disappear,
and every `get()` returns a fresh object. The synchronous `node:sqlite` driver
is documented with its large-value boundary in `docs/storage-sqlite.md`.

## Node adapter

`serve()` uses the fast path by default: no full `Request`/`Response` per
request. In the HTTP benchmark, p50 was **2/2/3 ms** for fast versus
**4/4/6 ms** for rich on GET `/`, GET `/json`, and POST `/echo` — roughly
**1.8×** more requests per second on all three.

```ts
serve(app, { port: 3000 }); // fast (default)
serve(app, { port: 3000, richRequest: true }); // full Request: clone, signal, streams
```

The table of differences (headers API, `pathname`, `body`, `instanceof
Request`) is in [`packages/backend/node/README.md`](packages/backend/node/README.md).
Both modes canonicalize the request target with the same URL parser: `.`/`..`
and their percent-encoded forms cannot reach a handler as raw segments. `Host`
never shapes the path; it is exposed as untrusted `ctx.host`, and an invalid
Host is a 400. HSTS and CSP are not set by default — add them at the edge or in
middleware when the app is browser-facing.

For redirects and absolute links set `publicOrigin`:

```ts
serve(app, { publicOrigin: 'https://api.example.com' });
// ctx.request.url → https://api.example.com/users/42
```

## Static files and Range

```ts
import { serveStatic } from '@angarika/node';

app.get('/assets/*', serveStatic({ root: './public' }));
app.get('/*', serveStatic({ root: './dist', spa: true }));
```

Streaming, ETag/304, `Cache-Control: no-cache` by default, traversal and
out-of-root symlinks return 404. Single-range requests return 206 with
`Content-Range`; suffix ranges and end truncation work; a start beyond EOF
returns 416; multiple ranges fall back to 200 (no multipart/byteranges).
`HEAD` keeps Range semantics. Details: `docs/static.md`.

## WebSockets

```ts
import { websocket } from '@angarika/websocket';

app.ws('/chat/:room', (socket, handshake) => {
  socket.data.set('room', handshake.params.room);
  socket.onMessage((data) => socket.send(data));
});

const server = serve(app, {
  port: 3000,
  ...websocket(app),
});
```

Upgrades go through the same middleware pipeline, so guards work without
special code. `send()` returns `SEND_OK | SEND_BACKPRESSURED | SEND_CLOSED`
synchronously. Soft backpressure starts at 64 KiB; a hard 1 MiB limit closes
the socket with code 1013, and the hub removes it through the normal
`onDispose` path. The full contract is in `docs/ws-contract.md`.

## Benchmarks and decisions

Run the harness in `bench/`:

```bash
cd bench
pnpm bench
SCENARIOS=hello,json FRAMEWORKS=angarika,bare pnpm bench
```

Every optimization is accepted only above a **5% p50** threshold. Three
review proposals did not clear it and are documented with their numbers:

- response serializers: 0.47× of `JSON.stringify` — rejected;
- router micro-optimization: 0.1–0.2 µs of a 7.56 µs request — rejected;
- static `open+fstat`/LRU: 3.1% of a 1 MiB response — rejected, and LRU would
  weaken symlink protection.

See `docs/bench-*.md` for the full methodology and caveats.

## Commands

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm lint
pnpm format
pnpm mutation   # Stryker, auth (см. docs/mutation-testing.md)
pnpm sbom:generate  # CycloneDX SBOM по пакетам в sbom/ (не коммитится)
```

## Principles

- **Zero runtime dependencies** in the core and transports.
- **The core never imports `node:*`**; platform code lives in
  `@angarika/node`.
- **Ports over hard coupling**: sync ports on the hot path, async ports for
  sidecars.
- **Comments explain why**, not what.
- **Simple by default, flexible on demand.**
- **Packages depend on the core, not on each other**; density comes from the
  shared IR.
- **Native code only from profiling data**, with documented triggers.

## License

MIT.
