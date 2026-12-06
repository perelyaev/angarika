# Angarika

[![CI](https://github.com/angarika-ru/angarika/actions/workflows/ci.yml/badge.svg)](https://github.com/angarika-ru/angarika/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@angarika/backend-core.svg)](https://www.npmjs.com/package/@angarika/backend-core)

[English](./README.md) | **Русский**

Открытый TypeScript-фреймворк для бэкенда, построенный вокруг явных
контрактов: схемы на роутах, генерация валидации и порты для всего, что
касается внешнего мира — хранилищ, очередей, почты, WebSocket.

Сайт: **https://angarika.ru** · Демо: **https://demo.angarika.ru** ·
Репозиторий: **https://github.com/angarika-ru/angarika**

![Контактная форма Angarika: валидация по схеме, письмо через SmtpMail](docs/assets/demo.png)

## Зачем Angarika

- **Схемы первичны, runtime-зависимостей нет.** Опишите контракт роута один
  раз — получите валидацию, OpenAPI, типизированный клиент и MCP-сервер из
  одного IR.
- **Порты, а не фреймворки.** `StoragePort`, `QueuePort`, `BrokerPort`,
  `ValidatorPort` — замените память на SQLite или принесите свой адаптер, не
  трогая код приложения.
- **Быстро по умолчанию.** Node-адаптер по умолчанию использует лёгкий путь;
  полный `Request` включается через `richRequest: true`, когда нужны
  `clone()`, `signal` или поток тела.
- **Бенчмарки живут в репозитории.** Решения о производительности подкреплены
  цифрами в `docs/bench-*.md` — включая оптимизации, которые отклонены
  собственными замерами.

## Быстрый старт

```bash
npm create angarika-backend@latest my-app
cd my-app
npm install
npm run dev
```

Или вручную:

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

const server = listen(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => process.exit(result === 'drained' ? 0 : 1));
});
```

## Пакеты

| Пакет                              | Что делает                                                           |
| ---------------------------------- | -------------------------------------------------------------------- |
| `@angarika/backend-core`           | App, роутер, контекст, валидация, порты. Без `node:*`                |
| `@angarika/backend-node`           | Адаптер `node:http`, graceful shutdown, fast-mode по умолчанию       |
| `@angarika/backend-node-ws`        | WebSocket-транспорт для Node (`ws`)                                  |
| `@angarika/backend-auth`           | JWT HS256, `AuthPort`, guards `requireAuth`/`requireRole`            |
| `@angarika/backend-openapi`        | Генератор OpenAPI 3.1 из IR                                          |
| `@angarika/backend-mcp`            | MCP-инструменты из IR: JSON-RPC over stdio                           |
| `@angarika/backend-hub`            | Комнаты, broadcast, history/replay поверх `StoragePort`              |
| `@angarika/backend-static`         | Статика, ETag/304, Range, защита от traversal                        |
| `@angarika/backend-client`         | Генератор типизированного клиента из IR                              |
| `@angarika/backend-testing`        | `MemoryTransport` и общий контракт-сьют `StoragePort`                |
| `@angarika/backend-mail`           | `MailPort` и SMTP-клиент через submission-релей                      |
| `@angarika/backend-storage`        | `StoragePort` + in-memory адаптер с TTL и префиксами                 |
| `@angarika/backend-storage-sqlite` | Персистентный `StoragePort` на `node:sqlite` (WAL, TTL)              |
| `@angarika/backend-queue`          | `QueuePort` + in-memory очередь: at-most-once, delay, graceful close |
| `create-angarika-backend`          | Шаблон проекта (`npm create angarika-backend`)                       |

В релизном конвейере **15** пакетов: 14 под `@angarika/*` плюс
`create-angarika-backend` — он вне скоупа.

## Роуты и валидация

Схемы используют **Standard Schema V1**, поэтому zod, valibot, arktype и
superstruct работают без адаптеров под каждую библиотеку:

```ts
import { z } from 'zod';

app.post('/users', {
  body: z.object({ email: z.email(), age: z.number().min(18) }),
  handler: (ctx) => {
    // ctx.body уже проверен и типизирован схемой
  },
});
```

Валидация выполняется после middleware и до хендлера: auth может вернуть 401
раньше разбора тела, а хендлер не увидит невалидные данные. Ошибка схемы —
400 с `issues` и `requestId` в едином формате.

`queryArrays` объявляет повторяющиеся query-параметры:

```ts
app.get('/users', {
  query: z.object({ ids: z.array(z.string()) }),
  queryArrays: ['ids'],
  handler: (ctx) => ctx.input.query.ids, // ?ids=1&ids=2 → ['1','2']
});
```

Скаляры при дублях сохраняют последнее значение (`?a=1&a=2` → `'2'`), как и
раньше. `queryArrays` — единственный механизм array-query; будущий вывод из IR
должен заполнять это поле, а не вводить второй формат.

## Один IR — много артефактов

`app.routes()` возвращает пути, методы и схемы без запущенного сервера.
Этот же IR питает OpenAPI, типизированный клиент, MCP-инструменты и админки.

```ts
import { generateOpenApi } from '@angarika/backend-openapi';
import { generateClient, writeClient } from '@angarika/backend-client';
import { z } from 'zod';

const spec = generateOpenApi(app.routes(), {
  info: { title: 'Angarika API', version: '1.0.0' },
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});
await writeClient(files, './frontend/api/generated');
```

Сгенерированный клиент самодостаточен: `client.ts`, `types.ts`, `errors.ts` и
`ws.ts` лежат в вашем проекте без runtime-пакета. Побайтовый гейт в CI
перегенерирует артефакты демо из текущего IR.

## Хранилище

`StoragePort` асинхронный по контракту, поэтому удалённый адаптер не меняет
места вызова. Значения — JSON-совместимые; сериализацию делает адаптер.

```ts
import { createMemoryStorage } from '@angarika/backend-storage';
import { createSqliteStorage } from '@angarika/backend-storage-sqlite';

const memory = createMemoryStorage();
const sqlite = createSqliteStorage({ path: './data/app.sqlite' });

await sqlite.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
```

Оба адаптера проходят один `describeStorageContract` из
`@angarika/backend-testing`. SQLite использует WAL и `busy_timeout`,
поддерживает TTL и `sweep()`, а `keys(prefix)` сканирует диапазоном, не `LIKE`.

JSON round-trip — явный контракт адаптера: `Date` становится строкой,
`Map`/`Set`/экземпляры классов теряют прототип, `undefined`-поля исчезают,
каждый `get()` возвращает новый объект. Синхронный драйвер `node:sqlite`
и его граница по большим значениям описаны в `docs/storage-sqlite.md`.

## Node-адаптер

`listen()` по умолчанию использует fast-путь: без полного `Request`/`Response`
на каждый запрос. В HTTP-замере p50 — **2/2/3 мс** у fast против **4/4/6 мс**
у rich на GET `/`, GET `/json` и POST `/echo`: примерно **1,8×** больше
запросов в секунду на всех трёх сценариях.

```ts
listen(app, { port: 3000 }); // fast (по умолчанию)
listen(app, { port: 3000, richRequest: true }); // полный Request: clone, signal, потоки
listen(app, { port: 3000, fast: false }); // legacy-алиас richRequest
```

Таблица различий (headers API, `pathname`, `body`, `instanceof Request`) — в
[`packages/backend/node/README.md`](packages/backend/node/README.md).
Если переданы оба флага, пишется `listen.flags.conflict`; побеждает
`richRequest`.

## Статика и Range

```ts
import { serveStatic } from '@angarika/backend-static';

app.get('/assets/*', serveStatic({ root: './public' }));
app.get('/*', serveStatic({ root: './dist', spa: true }));
```

Стриминг, ETag/304, `Cache-Control: no-cache` по умолчанию, traversal и
симлинки наружу корня — 404. Один диапазон — 206 с `Content-Range`; suffix и
усечение конца работают; начало за EOF — 416; несколько диапазонов — 200
целиком (multipart/byteranges не поддерживаем). `HEAD` сохраняет семантику
Range. Детали: `docs/static.md`.

## WebSocket

```ts
import { upgradeWebSockets } from '@angarika/backend-node-ws';

app.ws('/chat/:room', (socket, handshake) => {
  socket.data.set('room', handshake.params.room);
  socket.onMessage((data) => socket.send(data));
});

const server = listen(app, {
  port: 3000,
  upgrade: upgradeWebSockets(app),
});
```

Апгрейды идут через тот же middleware-пайплайн, поэтому guards работают без
спец-кода. `send()` синхронно возвращает
`SEND_OK | SEND_BACKPRESSURED | SEND_CLOSED`. Мягкий backpressure начинается с
64 КиБ; жёсткий лимит 1 МиБ закрывает сокет кодом 1013, и hub убирает его
штатным путём `onDispose`. Полный контракт — в `docs/ws-contract.md`.

## Бенчмарки и решения

Запуск harness в `bench/`:

```bash
cd bench
pnpm bench
SCENARIOS=hello,json FRAMEWORKS=angarika,bare pnpm bench
```

Оптимизация принимается только при **5% p50**. Три предложения из ревью
порог не прошли и записаны с цифрами:

- сериализаторы ответов: 0,47× от `JSON.stringify` — отклонено;
- микрооптимизация роутера: 0,1–0,2 µs из 7,56 µs запроса — отклонено;
- статика `open+fstat`/LRU: 3,1% ответа на 1 МиБ — отклонено, а LRU ослабил
  бы защиту от подмены симлинка.

Полная методика и оговорки — в `docs/bench-*.md`.

## Команды

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm lint
pnpm format
```

## Принципы

- **Ноль runtime-зависимостей** в ядре и транспортах.
- **Ядро не импортирует `node:*`**; платформенный код живёт в
  `@angarika/backend-node`.
- **Порты вместо жёстких связей**: синхронные на горячем пути, асинхронные для
  sidecar.
- **Комментарии объясняют «почему»**, а не «что».
- **Просто по умолчанию, гибко по требованию.**
- **Пакеты зависят от ядра, а не друг от друга**; плотность — через общий IR.
- **Нативный код только по данным профиля**, с записанными триггерами.

## Лицензия

MIT.
