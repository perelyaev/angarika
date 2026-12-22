# @angarika/auth

JWT HS256 and `AuthPort` for Angarika: `requireAuth`/`requireRole` guards, a
lazy `ctx.principal`, and verification on every request and WS upgrade.

## Install

```bash
npm i @angarika/core @angarika/auth @angarika/node
```

## Example

```ts
import { createApp, requireAuth } from '@angarika/core';
import { createJwtAuth } from '@angarika/auth';
import { nodeCrypto } from '@angarika/node';

const key = new TextEncoder().encode(process.env.JWT_SECRET);

const app = createApp({
  auth: createJwtAuth({ key, crypto: nodeCrypto }),
});

app.get('/me', {
  guards: [requireAuth()],
  handler: (ctx) => ctx.principal,
});
```

Docs: https://angarika.ru

MIT © Angarika contributors
