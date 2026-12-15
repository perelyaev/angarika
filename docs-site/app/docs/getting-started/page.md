# Быстрый старт

Angarika — TypeScript-бэкенд на стандартных `Request`/`Response`. Ядро не
импортирует `node:*`; Node-транспорт подключается пакетом `@angarika/node`.
Нужен Node 24+ и npm.

## Онбординг за 15 минут

### 1. Создать проект

```bash
npm create angarika@latest my-api
cd my-api
npm install
npm run dev
```

`npm create` только создаёт файлы; зависимости ставит `npm install`.
Ожидаемый вывод:

```text
my-api: http://127.0.0.1:3000
```

Шаблон содержит:

- `src/app.ts` — приложение и запуск сервера;
- `package.json` — скрипты `dev`, `start`, `typecheck`;
- `tsconfig.json` — строгий TypeScript, ESM;
- `README.md` и `.gitignore`.

### 2. Проверить три запроса

В другом терминале:

```bash
curl http://127.0.0.1:3000/
# {"ok":true,"service":"my-api"}

curl http://127.0.0.1:3000/hello/Аня
# {"hello":"Аня"}

curl -X POST http://127.0.0.1:3000/hello \
  -H 'content-type: application/json' \
  -d '{"name":"Аня"}'
# {"hello":"Аня"}
```

Если все три ответа совпали — базовая установка готова.

### 3. Понять `src/app.ts`

В шаблоне нет отдельного `server.ts`: приложение и запуск живут в одном файле.

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import { z } from 'zod';

const Hello = z.object({ name: z.string().min(1) });

const app = createApp()
  .get('/', () => ({ ok: true, service: 'my-api' }))
  .get('/hello/:name', (ctx) => ({ hello: ctx.params['name'] ?? 'world' }))
  .post('/hello', {
    body: Hello,
    handler: (ctx) => ({ hello: ctx.body.name }),
  });

const handle = serve(app, {
  port: Number(process.env['PORT'] ?? 3000),
  host: '127.0.0.1',
});

await handle.ready();
console.log(`my-api: http://127.0.0.1:${String(handle.port)}`);
```

- `createApp()` собирает маршруты;
- `z.object` — Standard Schema для body;
- `serve()` запускает Node-сервер на loopback;
- `PORT` можно переопределить: `PORT=8080 npm run dev`.

### 4. Добавить свой маршрут

Измените `src/app.ts`:

```ts
.get('/time', () => ({ now: new Date().toISOString() }))
```

Перезапустите `npm run dev` (в шаблоне нет watch-режима) и проверьте:

```bash
curl http://127.0.0.1:3000/time
# {"now":"2026-..."}
```

Остановка сервера — `Ctrl+C`.

### 5. Самопроверка

- [ ] `node -v` показывает v24 или новее;
- [ ] `npm run dev` печатает URL и не падает;
- [ ] `/` возвращает `{"ok":true,...}`;
- [ ] `/hello/Аня` возвращает `{"hello":"Аня"}`;
- [ ] `POST /hello` с `{"name":"Аня"}` возвращает `{"hello":"Аня"}`;
- [ ] пустой `name` даёт `400` с JSON-ошибкой, а не HTML-стеком;
- [ ] новый `/time` отвечает после перезапуска.

## Если что-то не так

| Симптом                        | Причина / действие                           |
| ------------------------------ | -------------------------------------------- |
| `EADDRINUSE`                   | порт 3000 занят: `PORT=3001 npm run dev`     |
| `Cannot find package`          | не выполнен `npm install` в каталоге проекта |
| `Unknown file extension ".ts"` | запуск не через `npm run dev`/`tsx`          |
| Старый ответ после правки      | шаблон не watch: перезапустите `npm run dev` |

## Дальше

- [Маршруты и файловые конвенции](/docs/routing);
- [Очереди](/docs/queue) — фоновые задачи;
- [React и страницы](/docs/react) — SSR без гидратации;
- [CLI](/docs/cli) — команды `angarika`;
- [Деплой](/docs/deployment) — systemd и nginx.
