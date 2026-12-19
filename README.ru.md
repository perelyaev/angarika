# Angarika

[![CI](https://github.com/perelyaev/angarika/actions/workflows/ci.yml/badge.svg)](https://github.com/perelyaev/angarika/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@angarika/core.svg)](https://www.npmjs.com/package/@angarika/core)

[English](./README.md) | **Русский**

Открытый TypeScript-фреймворк для бэкенда, построенный вокруг явных
контрактов: схемы на роутах, генерация валидации и порты для всего, что
касается внешнего мира — хранилищ, очередей, почты, WebSocket.

Сайт: **https://angarika.ru** · Демо: **https://demo.angarika.ru** ·
Репозиторий: **https://github.com/perelyaev/angarika**

Канонический план экосистемы и фреймворка: [ROADMAP.md](./ROADMAP.md)

Публичные точки входа: [docs/api-reference.md](./docs/api-reference.md) ·
гарантии адаптеров: [docs/adapter-matrix.md](./docs/adapter-matrix.md)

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
npm create angarika@latest my-app
cd my-app
npm install
npm run dev
```

CLI проекта — IR-роуты, `make:*`, `generate:*`, `doctor`, `dev`/`build`/`start`:
см. [docs/cli.md](docs/cli.md) (`@angarika/cli`).

Или вручную:

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

const server = serve(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => process.exit(result === 'drained' ? 0 : 1));
});
```

## Пакеты

| Пакет                        | Что делает                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `@angarika/core`             | App, роутер, контекст, валидация, порты. Без `node:*`                              |
| `@angarika/cors`             | CORS-middleware с явной политикой origin                                           |
| `@angarika/metrics`          | Prometheus-метрики без зависимостей                                                |
| `@angarika/node`             | Адаптер `node:http`, graceful shutdown, fast-mode по умолчанию                     |
| `@angarika/websocket`        | WebSocket-транспорт для Node (`ws`)                                                |
| `@angarika/auth`             | JWT HS256, `AuthPort`, guards `requireAuth`/`requireRole`                          |
| `@angarika/openapi`          | Генератор OpenAPI 3.1 из IR                                                        |
| `@angarika/mcp`              | MCP-инструменты из IR: JSON-RPC over stdio                                         |
| `@angarika/hub`              | Комнаты, broadcast, history/replay поверх `StoragePort`                            |
| `@angarika/file-server`      | Статика, ETag/304, Range, защита от traversal                                      |
| `@angarika/client-generator` | Генератор типизированного клиента из IR                                            |
| `@angarika/react`            | React-хуки: провайдер, `useQuery`, `useMutation`, `useSubscription` с AbortSignal  |
| `@angarika/render-react`     | SSR страниц: `createPageHandler`, layouts, markdown, сборка через esbuild          |
| `@angarika/vue`              | Vue-композаблы: плагин, `useQuery`, `useMutation`, `useSubscription` с AbortSignal |
| `@angarika/pwa`              | Манифест, service worker и офлайн-очередь мутаций PWA                              |
| `@angarika/testing`          | `MemoryTransport` + контракт-сьюты storage, rate-limit и очереди                   |
| `@angarika/mail`             | `MailPort` и SMTP-клиент через submission-релей                                    |
| `@angarika/storage`          | `StoragePort` + in-memory адаптер с TTL и префиксами                               |
| `@angarika/storage-sqlite`   | Персистентный `StoragePort` на `node:sqlite` (WAL, TTL)                            |
| `@angarika/migrations`       | SQL-миграции и сиды: строгий порядок, checksum, rollback                           |
| `@angarika/rate-limit`       | `RateLimitPort` + in-memory fixed-window адаптер                                   |
| `@angarika/queue`            | `QueuePort` + in-memory очередь: at-most-once, delay, graceful close               |
| `@angarika/queue-sqlite`     | Durable `QueuePort` на `node:sqlite`: at-least-once, visibility, retry/DLQ         |
| `@angarika/payments`         | `PaymentProvider`: контракт, memory и ЮKassa, HMAC-вебхуки, durable-события        |
| `@angarika/billing`          | Счета, попытки оплаты, append-only ledger и SQLite inbox/outbox                    |
| `create-angarika`            | Шаблон проекта (`npm create angarika`)                                             |
| `@angarika/cli`              | CLI `angarika`: IR, `make:*`, `generate:*`, `add render`, doctor, dev/build/start  |

В релизном конвейере **27** пакетов: 26 под `@angarika/*` плюс
`create-angarika` — он вне скоупа.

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
import { generateOpenApi } from '@angarika/openapi';
import { generateClient, writeClient } from '@angarika/client-generator';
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

### Frontend-адаптеры

`@angarika/react` и `@angarika/vue` добавляют к сгенерированному клиенту
провайдер и `useQuery`/`useMutation`/`useSubscription`. Каждый фетчер и мутатор
получает `AbortSignal`: unmount, смена deps и refetch отменяют устаревший
запрос, а WS-подписки закрывают сокет при unmount. Оба пакета — только
peer-зависимости: бэкенд не зависит от React и Vue.

```tsx
import { AngarikaProvider, useQuery } from '@angarika/react';
import { createClient } from './api/generated/client.js';

const client = createClient({ baseUrl: '/api' });

function Users() {
  const { data, isLoading } = useQuery((signal) => client.getUsers(undefined, { signal }));
  return isLoading ? (
    <p>Loading…</p>
  ) : (
    <ul>
      {data?.map((user) => (
        <li key={user.id}>{user.name}</li>
      ))}
    </ul>
  );
}

<AngarikaProvider client={client}>
  <Users />
</AngarikaProvider>;
```

`angarika add render react|vue` создаёт отдельный пакет `web/` (Vite с
dev-прокси на бэкенд), не трогая `package.json` бэкенда. Детали и SSR:
[`docs/frontend.md`](docs/frontend.md).

### Серверный рендер страниц

`@angarika/render-react` рендерит `app/**/page.tsx` и markdown-страницы
`app/**/page.md` в HTML на сервере: `data(ctx)` возвращает props, `validate`
проверяет params/query, опциональная цепочка `layout.tsx` оборачивает страницу,
React остаётся peer-зависимостью. CLI собирает TSX через esbuild, а markdown
через `marked` в `.angarika/pages`, рантайм импортирует только готовый ESM.
Кэш, layouts, правила markdown, таймауты, коды ответов и правило
`app.get('/*', handler)` — в [`docs/page-render.md`](docs/page-render.md).

```tsx
// app/products/[id]/page.tsx
export default function Page({ name }: { name: string }) {
  return <h1>{name}</h1>;
}

export const data = async (ctx) => ({ name: await loadName(ctx.params.id) });
```

## Хранилище

`StoragePort` асинхронный по контракту, поэтому удалённый адаптер не меняет
места вызова. Значения — JSON-совместимые; сериализацию делает адаптер.

```ts
import { createMemoryStorage } from '@angarika/storage';
import { createSqliteStorage } from '@angarika/storage-sqlite';

const memory = createMemoryStorage();
const sqlite = createSqliteStorage({ path: './data/app.sqlite' });

await sqlite.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
```

Оба адаптера проходят один `describeStorageContract` из
`@angarika/testing`. SQLite использует WAL и `busy_timeout`,
поддерживает TTL и `sweep()`, а `keys(prefix)` сканирует диапазоном, не `LIKE`.

JSON round-trip — явный контракт адаптера: `Date` становится строкой,
`Map`/`Set`/экземпляры классов теряют прототип, `undefined`-поля исчезают,
каждый `get()` возвращает новый объект. Синхронный драйвер `node:sqlite`
и его граница по большим значениям описаны в `docs/storage-sqlite.md`.

## Node-адаптер

`serve()` по умолчанию использует fast-путь: без полного `Request`/`Response`
на каждый запрос. В HTTP-замере p50 — **2/2/3 мс** у fast против **4/4/6 мс**
у rich на GET `/`, GET `/json` и POST `/echo`: примерно **1,8×** больше
запросов в секунду на всех трёх сценариях.

```ts
serve(app, { port: 3000 }); // fast (по умолчанию)
serve(app, { port: 3000, richRequest: true }); // полный Request: clone, signal, потоки
serve(app, { port: 3000, fast: false }); // legacy-алиас richRequest
```

Таблица различий (headers API, `pathname`, `body`, `instanceof Request`) — в
[`packages/backend/node/README.md`](packages/backend/node/README.md).
Если переданы оба флага, пишется `serve.flags.conflict`; побеждает
`richRequest`.

## Статика и Range

```ts
import { serveStatic } from '@angarika/file-server';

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
import { websocket } from '@angarika/websocket';

app.ws('/chat/:room', (socket, handshake) => {
  socket.data.set('room', handshake.params.room);
  socket.onMessage((data) => socket.send(data));
});

const server = serve(app, {
  port: 3000,
  ...websocket(app),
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
  `@angarika/node`.
- **Порты вместо жёстких связей**: синхронные на горячем пути, асинхронные для
  sidecar.
- **Комментарии объясняют «почему»**, а не «что».
- **Просто по умолчанию, гибко по требованию.**
- **Пакеты зависят от ядра, а не друг от друга**; плотность — через общий IR.
- **Нативный код только по данным профиля**, с записанными триггерами.

## Лицензия

MIT.
