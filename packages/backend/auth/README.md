# @angarika/backend-auth

JWT HS256 and `AuthPort` for Angarika: `requireAuth`/`requireRole` guards, a
lazy `ctx.principal`, and verification on every request and WS upgrade.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-auth @angarika/backend-node
```

## Example

```ts
import { createApp, requireAuth } from '@angarika/backend-core';
import { jwtAuth } from '@angarika/backend-auth';
import { nodeCrypto } from '@angarika/backend-node';

const key = new TextEncoder().encode(process.env.JWT_SECRET);

const app = createApp({
  auth: jwtAuth({ key, crypto: nodeCrypto }),
});

app.get('/me', {
  guards: [requireAuth()],
  handler: (ctx) => ctx.principal,
});
```

Docs: https://angarika.ru

MIT © Angarika contributors
