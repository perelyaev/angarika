# @angarika/backend-openapi

Генератор OpenAPI 3.1 из IR Angarika: пути, параметры, body/response,
security по guards и единый `ErrorResponse`.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-openapi zod
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { generateOpenApi } from '@angarika/backend-openapi';
import { z } from 'zod';

const app = createApp();
app.get('/health', () => ({ ok: true }));

const document = generateOpenApi(app.routes(), {
  info: { title: 'My API', version: '1.0.0' },
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
