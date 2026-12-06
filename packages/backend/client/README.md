# @angarika/backend-client

TypeScript client generator from the IR: `client.ts`, `types.ts`, `errors.ts`,
and `ws.ts`. No dependencies, types from your schemas, and `ApiError`.

## Install

```bash
npm i -D @angarika/backend-client @angarika/backend-core zod
```

## Example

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

Docs: https://angarika.ru

MIT © Angarika contributors
