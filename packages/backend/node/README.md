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

## Host and request target

`Host` never shapes the path: `request.url` is built from a constant
`http://localhost` origin, and the header is exposed as untrusted `ctx.host`
(lowercased, with the port). A syntactically invalid Host — credentials,
slashes, port above 65535, unbalanced IPv6 brackets — is rejected with `400`
in both modes, before the app sees the request.

Both modes canonicalize the request target with the same URL parser. `.`/`..`
segments and their percent-encoded forms are normalized identically, so a
wildcard handler never receives `../../etc/passwd` as `ctx.params['*']`.
Named path parameters are decoded once (malformed encoding is a `400`); the
wildcard stays raw.

`publicOrigin` sets the origin used in `request.url`, so redirects and
absolute links do not depend on an untrusted Host:

```ts
serve(app, { publicOrigin: 'https://api.example.com' });
// ctx.request.url → https://api.example.com/users/42
```

Only scheme, host, and port are allowed; a path, query, credentials, or a
non-http(s) scheme throws at startup. Without the option the origin stays
`http://localhost`.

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
