# @angarika/cors

CORS-политика для Angarika. Ноль зависимостей, без `node:*`, работает на любом
runtime.

```ts
import { createApp } from '@angarika/core';
import { installCors } from '@angarika/cors';

const app = createApp();

installCors(app, {
  origins: ['https://example.com'],
  methods: ['GET', 'POST'],
  allowedHeaders: ['content-type'],
  credentials: true,
  maxAge: 600,
});
```

`installCors` регистрирует preflight `OPTIONS /*` и middleware для обычных
ответов. Если preflight должен обрабатываться иначе, используйте отдельно:

```ts
import { cors } from '@angarika/cors';

app.use(cors({ origins: ['https://example.com'] }));
```

Правила:

- `origins: '*'` нельзя сочетать с `credentials: true` — при credentials
  возвращается конкретный origin;
- при разрешённом origin выставляется `Vary: Origin`;
- чужой origin не получает `Access-Control-Allow-Origin`.
