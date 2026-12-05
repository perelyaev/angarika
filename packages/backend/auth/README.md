# @angarika/backend-auth

JWT HS256 и `AuthPort` для Angarika: guards `requireAuth`/`requireRole`,
ленивый `ctx.principal`, проверка на каждом запросе и WS-апгрейде.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-auth @angarika/backend-node
```

## Пример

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

Полная документация: https://angarika.ru

MIT © Angarika contributors
