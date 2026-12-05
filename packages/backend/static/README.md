# @angarika/backend-static

Раздача статики обычным роутом: стриминг, ETag/304, traversal-защита через
`realpath`, `Cache-Control` и SPA-fallback.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-static
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { serveStatic } from '@angarika/backend-static';

const app = createApp();

app.get('/assets/*', serveStatic({ root: './public' }));
// SPA: неизвестный путь → index.html
app.get('/*', serveStatic({ root: './public', spa: true }));
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
