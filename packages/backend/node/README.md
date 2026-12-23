# @angarika/node

`node:http` transport on top of the standard `Request`/`Response`: graceful
shutdown, socket states, body limit, and a fast mode.

## Install

```bash
npm i @angarika/core @angarika/node
```

## Example

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';

const app = createApp();
app.get('/health', () => ({ ok: true }));

const server = serve(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => {
    process.exit(result === 'drained' ? 0 : 1);
  });
});
```

## Fast vs rich request

By default `serve()` uses the lightweight `FastRequest` — faster, but
`ctx.request` is not a full `Request`. To get the full object back:

```ts
serve(app, { port: 3000, richRequest: true });
```

| Capability                                | fast (default)   | richRequest: true        |
| ----------------------------------------- | ---------------- | ------------------------ |
| `request.method/url`                      | yes              | yes                      |
| `request.pathname`                        | yes (ready path) | no; path from `ctx.path` |
| `request.headers.get/has`                 | yes              | yes                      |
| `request.headers.forEach/entries`         | no               | yes                      |
| `request.text()`                          | yes              | yes                      |
| `request.clone/json/formData/arrayBuffer` | no               | yes                      |
| `request.body` / `request.signal`         | no               | yes                      |
| `request instanceof Request`              | false            | true                     |

Use `richRequest: true` for the full `Request`; there is no second flag.

## Server timeouts

Defaults match Node: `keepAliveTimeout` 5 s, `headersTimeout` 60 s,
`requestTimeout` 300 s. Behind a proxy with a 60 s+ idle timeout raise
`keepAliveTimeout` to 65 s, otherwise the proxy closes the connection first:

```ts
serve(app, {
  port: 3000,
  keepAliveTimeout: 65_000,
  headersTimeout: 66_000,
  requestTimeout: 120_000,
});
```

`headersTimeout` must be greater than `keepAliveTimeout`; `requestTimeout: 0`
disables the request limit.

Docs: https://angarika.ru

MIT © Angarika contributors
