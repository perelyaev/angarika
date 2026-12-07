# @angarika/file-server

Serve static files as a regular route: streaming, ETag/304, traversal
protection through `realpath`, `Cache-Control`, and an SPA fallback.

## Install

```bash
npm i @angarika/core @angarika/file-server
```

## Example

```ts
import { createApp } from '@angarika/core';
import { serveStatic } from '@angarika/file-server';

const app = createApp();

app.get('/assets/*', serveStatic({ root: './public' }));
// SPA: unknown path → index.html
app.get('/*', serveStatic({ root: './public', spa: true }));
```

Docs: https://angarika.ru

MIT © Angarika contributors
