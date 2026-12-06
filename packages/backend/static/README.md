# @angarika/backend-static

Serve static files as a regular route: streaming, ETag/304, traversal
protection through `realpath`, `Cache-Control`, and an SPA fallback.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-static
```

## Example

```ts
import { createApp } from '@angarika/backend-core';
import { serveStatic } from '@angarika/backend-static';

const app = createApp();

app.get('/assets/*', serveStatic({ root: './public' }));
// SPA: unknown path → index.html
app.get('/*', serveStatic({ root: './public', spa: true }));
```

Docs: https://angarika.ru

MIT © Angarika contributors
