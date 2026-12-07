# @angarika/openapi

OpenAPI 3.1 generator from the Angarika IR: paths, parameters, body/response,
security from guards, and a single `ErrorResponse`.

## Install

```bash
npm i @angarika/core @angarika/openapi zod
```

## Example

```ts
import { createApp } from '@angarika/core';
import { generateOpenApi } from '@angarika/openapi';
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
