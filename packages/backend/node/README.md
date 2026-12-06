# @angarika/backend-node

`node:http` transport on top of the standard `Request`/`Response`: graceful
shutdown, socket states, body limit, and a fast mode.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-node
```

## Example

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();
app.get('/health', () => ({ ok: true }));

const server = listen(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => {
    process.exit(result === 'drained' ? 0 : 1);
  });
});
```

## Fast vs rich request

By default `listen()` uses the lightweight `FastRequest` — faster, but
`ctx.request` is not a full `Request`. To get the full object back:

```ts
listen(app, { port: 3000, richRequest: true });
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

The legacy `fast: false` works as `richRequest: true` (legacy alias). If both
flags are passed, rich wins and `listen.flags.conflict` is written to the logger.

Docs: https://angarika.ru

MIT © Angarika contributors
