# @angarika/backend-core

Ядро Angarika: Web Fetch API (`Request`/`Response`), trie-роутер, middleware,
типизированный контекст и валидация Standard Schema. Без зависимостей от Node.

## Установка

```bash
npm i @angarika/backend-core
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

export default app;
```

HTTP-сервер подключается отдельно — `@angarika/backend-node`.

Полная документация: https://angarika.ru

MIT © Angarika contributors
