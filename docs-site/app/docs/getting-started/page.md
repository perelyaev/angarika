# Быстрый старт

Angarika — TypeScript-бэкенд на стандартных `Request`/`Response`. Ядро не
импортирует `node:*`, транспорт подключается пакетом `@angarika/node`. Для работы
нужен Node 24+.

## Установка

```bash
npm create angarika@latest my-api
cd my-api
npm install
npm run dev
```

Готовый проект уже содержит `src/app.ts`, `src/server.ts`, `angarika.config.ts`
и скрипты `dev`/`build`/`start`. Без интерактивных вопросов:

```bash
npm create angarika@latest my-api -- --yes
```

## Первый проект

Приложение — это обычный модуль, который экспортирует `createApp()`:

```ts
// src/app.ts
import { createApp } from '@angarika/core';

export const app = createApp()
  .get('/health', (ctx) => ctx.json({ ok: true }))
  .get('/hello/:name', (ctx) => ctx.json({ hello: ctx.params.name }));
```

Транспорт запускает Node-сервер и отдаёт graceful shutdown:

```ts
// src/server.ts
import { serve } from '@angarika/node';
import { app } from './app.js';

const handle = serve(app, { port: 3000, host: '127.0.0.1' });
await handle.ready();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void handle.shutdown().then(() => process.exit(0)));
}
```

## Первый маршрут

```bash
curl http://127.0.0.1:3000/hello/Аня
# {"hello":"Аня"}

angarika route:list
```

Параметры пути (`:name`), query и body описываются Standard Schema; результат
валидации попадает в handler, а ошибки — в единый JSON с `code` и `issues`.

## Дальше

- [Маршруты и файловые конвенции](/docs/routing);
- [Очереди](/docs/queue) — фоновые задачи;
- [React и страницы](/docs/react) — SSR без гидратации;
- [CLI](/docs/cli) — `route:list`, `pages:build`, `generate:*`;
- [Деплой](/docs/deployment) — systemd и nginx.
