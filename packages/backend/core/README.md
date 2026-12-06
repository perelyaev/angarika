# @angarika/backend-core

Angarika core: Web Fetch API (`Request`/`Response`), trie router, middleware,
typed context, and Standard Schema validation. No Node dependencies.

## Install

```bash
npm i @angarika/backend-core
```

## Example

```ts
import { createApp } from '@angarika/backend-core';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

export default app;
```

The HTTP server is plugged in separately — `@angarika/backend-node`.

Docs: https://angarika.ru

MIT © Angarika contributors
