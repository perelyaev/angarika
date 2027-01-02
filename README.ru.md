# Angarika

[![CI](https://github.com/perelyaev/angarika/actions/workflows/ci.yml/badge.svg)](https://github.com/perelyaev/angarika/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@angarika/core.svg)](https://www.npmjs.com/package/@angarika/core)

[English](./README.md) | **Русский**

Открытый TypeScript-фреймворк для **контракт-first API и fullstack-приложений**.
Опишите маршрут один раз — и получите валидацию, OpenAPI, типизированный
клиент и MCP-сервер из одного IR. Ядро остаётся без runtime-зависимостей;
валидация работает через Standard Schema, а UI, рендеринг, админка и данные —
необязательные слои на явных портах.

Сайт: **https://angarika.ru** · Демо: **https://demo.angarika.ru** ·
Репозиторий: **https://github.com/perelyaev/angarika**

Новичок? Начните с [быстрого старта](./docs/quick-start.en.md) или
[документации](https://angarika.ru/docs).

[Примеры](./examples/README.md) · [Карта документации](./docs/README.md) ·
[Участие](./CONTRIBUTING.md) · [Безопасность](./SECURITY.md) ·
[Кодекс поведения](./CODE_OF_CONDUCT.md)

Публичные точки входа: [docs/api-reference.md](./docs/api-reference.md) ·
гарантии адаптеров: [docs/adapter-matrix.md](./docs/adapter-matrix.md)
Гиды по миграции: [docs/migration-3.0.md](./docs/migration-3.0.md) ·
[docs/migration-4.0.md](./docs/migration-4.0.md)

![Контактная форма Angarika: валидация по схеме, письмо через SmtpMail](docs/assets/demo.png)

## Зачем Angarika

- **Схемы первичны, ядро без runtime-зависимостей.** Опишите контракт роута
  один раз — получите валидацию, OpenAPI, типизированный клиент и MCP-сервер
  из одного IR. Зависимости есть только у необязательных пакетов (render:
  `marked`/`highlight.js`, CLI: `tsx`).
- **Fullstack без привязки к UI.** Серверный рендеринг, страницы, блоки/острова
  и готовая админка — необязательные официальные пакеты, а не требования ядра.
  Начните с API и добавьте только те слои, которые нужны приложению.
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

| Пакет                 | Что делает                                                                            |
| --------------------- | ------------------------------------------------------------------------------------- |
| `@angarika/core`      | App, роутер, контекст, валидация, CORS, rate-limit, Prometheus-метрики; без `node:*`  |
| `@angarika/node`      | Адаптер `node:http`, статика с Range/ETag, graceful shutdown, fast-mode по умолчанию  |
| `@angarika/websocket` | WebSocket-транспорт для Node (`ws`)                                                   |
| `@angarika/auth`      | JWT HS256, `AuthPort`, guards `requireAuth`/`requireRole`                             |
| `@angarika/openapi`   | Генератор OpenAPI 3.1 из IR                                                           |
| `@angarika/mcp`       | MCP-инструменты из IR: JSON-RPC over stdio                                            |
| `@angarika/hub`       | Комнаты, broadcast, history/replay поверх `StoragePort`                               |
| `@angarika/blocks`    | Контракт блоков `PageDocument`, реестр, валидатор и React-адаптер в `./react`         |
| `@angarika/client`    | Генератор типизированного клиента из IR                                               |
| `@angarika/react`     | React-хуки: провайдер, `useQuery`, `useMutation`, `useSubscription` с AbortSignal     |
| `@angarika/ui`        | React UI-кит: доступные компоненты, CSS-токены, без runtime-зависимостей              |
| `@angarika/render`    | SSR страниц: `createPageHandler`, layouts, markdown, сборка через esbuild             |
| `@angarika/approuter` | Сканер `src/app`: конвенции page/layout/route в IR, диагностика                       |
| `@angarika/islands`   | Разметка `data-island` и клиентский загрузчик островов по реестру                     |
| `@angarika/html`      | HTML без фреймворка: `html`, экранирование и явный `raw()`                            |
| `@angarika/pwa`       | Манифест, service worker и офлайн-очередь мутаций PWA                                 |
| `@angarika/testing`   | `MemoryTransport` + контракт-сьюты storage, rate-limit и очереди                      |
| `@angarika/mail`      | `MailPort` и SMTP-клиент через submission-релей                                       |
| `@angarika/db`        | `StoragePort`, `QueuePort`, memory-адаптеры, миграции; `./feature` для queue-worker   |
| `@angarika/sqlite`    | SQLite-адаптеры на `node:sqlite`: очередь, KV-хранилище, миграции                     |
| `@angarika/postgres`  | PostgreSQL-адаптеры: StoragePort, MigrationStore и очередь с DLQ                      |
| `@angarika/redis`     | Redis-адаптеры: KV, rate limit и очередь с DLQ, node-redis/ioredis                    |
| `@angarika/settings`  | Типизированные несекретные runtime-настройки: Standard Schema, версии, SQLite         |
| `@angarika/admin`     | Контракт Admin API и серверная фича: сессии владельца, CSRF, команды, манифест, аудит |
| `@angarika/console`   | Готовый статический React SPA локальной консоли поверх Admin API                      |
| `create-angarika`     | Шаблон проекта (`npm create angarika`)                                                |
| `@angarika/cli`       | CLI `angarika`: IR, `make:*`, `generate:*`, `add render`, doctor, dev/build/start     |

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

Параметры пути декодируются один раз: `/u/john%20doe` → `john doe`, битое
процентное кодирование — 400, а не 500 из `decodeURIComponent` в коде
приложения. Wildcard `*` остаётся сырым (декодирование `%2F` создало бы
сегменты пути); декодируйте его сами только после проверки границы корня.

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

Известный путь с неподдерживаемым методом возвращает `405` и заголовок
`Allow`; guards на 405 не выполняются. Неизвестный путь по-прежнему `404`.

## Один IR — много артефактов

`app.routes()` возвращает пути, методы и схемы без запущенного сервера.
Этот же IR питает OpenAPI, типизированный клиент, MCP-инструменты и админки.

```ts
import { generateOpenApi } from '@angarika/openapi';
import { generateClient, writeClient } from '@angarika/client';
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

`@angarika/react` добавляет к сгенерированному клиенту
провайдер и `useQuery`/`useMutation`/`useSubscription`. Каждый фетчер и мутатор
получает `AbortSignal`: unmount, смена deps и refetch отменяют устаревший
запрос, а WS-подписки закрывают сокет при unmount. Пакет — только
peer-зависимость: бэкенд не зависит от React.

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

`angarika add render` создаёт отдельный пакет `web/` (Vite + React с
dev-прокси на бэкенд), не трогая `package.json` бэкенда.
`angarika add ui` копирует набор компонентов Angarika UI (Button, Input,
Card, Alert, Badge, Skeleton, Spinner и токены) в `web/` — без дополнительных
зависимостей, на CSS-переменных. Детали:
[`docs/frontend.md`](docs/frontend.md).

### Серверный рендер страниц

`@angarika/render` рендерит `app/**/page.tsx` и markdown-страницы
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
import { createMemoryStorage } from '@angarika/db';
import { createStorage } from '@angarika/sqlite';

const memory = createMemoryStorage();
const sqlite = createStorage({ path: './data/app.sqlite' });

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
```

Таблица различий (headers API, `pathname`, `body`, `instanceof Request`) — в
[`packages/backend/node/README.md`](packages/backend/node/README.md).
Оба режима канонизируют request-target одним URL-парсером: `.`/`..` и их
закодированные формы не доходят до хендлера сырыми сегментами. `Host` не
влияет на путь: он отдаётся как недоверенный `ctx.host`, а невалидный Host —
это 400. HSTS и CSP по умолчанию не выставляются — добавьте их на периметре
или в middleware, если приложение открыто браузеру.

Для редиректов и абсолютных ссылок задайте `publicOrigin`:

```ts
serve(app, { publicOrigin: 'https://api.example.com' });
// ctx.request.url → https://api.example.com/users/42
```

## Статика и Range

```ts
import { serveStatic } from '@angarika/node';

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
