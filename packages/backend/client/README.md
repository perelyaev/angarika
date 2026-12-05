# @angarika/backend-client

Генератор TypeScript-клиента из IR: `client.ts`, `types.ts`, `errors.ts` и
`ws.ts`. Без зависимостей, с типами из ваших схем и `ApiError`.

## Установка

```bash
npm i -D @angarika/backend-client @angarika/backend-core zod
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { generateClient, writeClient } from '@angarika/backend-client';
import { z } from 'zod';

const app = createApp();
app.get('/health', () => ({ ok: true }));

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});

await writeClient(files, './src/api');
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
