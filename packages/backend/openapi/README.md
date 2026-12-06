# @angarika/backend-openapi

OpenAPI 3.1 generator from the Angarika IR: paths, parameters, body/response,
security from guards, and a single `ErrorResponse`.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-openapi zod
```

## Example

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

Docs: https://angarika.ru

MIT © Angarika contributors
