# Angarika

[![CI](https://github.com/angarika-ru/angarika/actions/workflows/ci.yml/badge.svg)](https://github.com/angarika-ru/angarika/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@angarika/backend-core.svg)](https://www.npmjs.com/package/@angarika/backend-core)

Открытый бэкенд-фреймворк для российских приложений. Сайт: **https://angarika.ru** · Демо: **https://demo.angarika.ru** · Репозиторий: **https://github.com/angarika-ru/angarika**

![Контактная форма Angarika: валидация по схеме, письмо через SmtpMail](docs/assets/demo.png)

**[Попробовать живое демо →](https://demo.angarika.ru)**

- Ядро — TypeScript, Web Fetch API (`Request`/`Response`), без зависимостей от Node.
- Порты для «тяжёлых» частей: validation, crypto, queue — сегодня TS, позже Rust/WASM и Go-sidecar.
- Никаких NestJS/Express: явные роуты, middleware и контекст.

## Живое демо

**https://demo.angarika.ru** — контактная форма на самом фреймворке: схема
запроса в IR, валидация с 400, rate limit и honeypot, а письмо уходит через
`SmtpMail` на собственный Postfix с DKIM-подписью. Разбор кейса —
[docs/demo.md](docs/demo.md).

## Блог

[Блог Angarika](https://angarika.ru/blog/) — истории о том, как устроен
фреймворк и где он работает. Atom-фид: [/blog/feed.xml](https://angarika.ru/blog/feed.xml).

## Пакеты

| Пакет                              | Что внутри                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| `@angarika/backend-core`           | `App`, `Router`, `Context`, `HttpError`, middleware, валидация, порты. Без `node:*` |
| `@angarika/backend-node`           | Транспорт `node:http` поверх стандартных `Request`/`Response`, graceful shutdown    |
| `@angarika/backend-node-ws`        | WebSocket-транспорт для Node на основе `ws`                                         |
| `@angarika/backend-auth`           | JWT HS256 и `AuthPort`, guards (`requireAuth`, `requireRole`)                       |
| `@angarika/backend-openapi`        | Генератор OpenAPI 3.1 из IR (`generateOpenApi`)                                     |
| `@angarika/backend-mcp`            | MCP-инструменты из IR: JSON-RPC over stdio, `tools/call` через `app.handle`         |
| `@angarika/backend-hub`            | Комнаты и broadcast: `BrokerPort`, `LocalBroker`, history/replay на `StoragePort`   |
| `@angarika/backend-static`         | Статика: стриминг, ETag/304, traversal-защита, SPA-fallback                         |
| `@angarika/backend-client`         | Генератор клиента из IR: `client.ts`, `types.ts`, `errors.ts`, `ws.ts`              |
| `@angarika/backend-testing`        | `MemoryTransport`: виртуальные сокеты и апгрейды без сети                           |
| `@angarika/backend-mail`           | `MailPort` и SMTP-клиент через submission-релей                                     |
| `@angarika/backend-storage`        | `StoragePort` и in-memory key-value хранилище с TTL и префиксами                    |
| `@angarika/backend-storage-sqlite` | SQLite `StoragePort`: персистентность между рестартами, WAL, TTL                    |
| `@angarika/backend-queue`          | `QueuePort` и in-memory очередь: at-most-once, delay, graceful close                |
| `create-angarika-backend`          | `npm create angarika-backend` — шаблон проекта                                      |

В релизном конвейере **15** пакетов: 14 под скоупом `@angarika/*` плюс
`create-angarika-backend` (он вне скоупа, поэтому при подсчёте по префиксу
теряется).

Позже по той же схеме: `@angarika/frontend-*`, `@angarika/cms-*`.

## Быстрый старт

```bash
npm i @angarika/backend-core @angarika/backend-node
```

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

const server = listen(app, { port: 3000, shutdownTimeout: 10_000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => {
    console.log(result); // 'drained' | 'timeout'
    process.exit(result === 'drained' ? 0 : 1);
  });
});
```

`listen()` возвращает `ListenHandle`:

| Метод                   | Что делает                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `ready()`               | резолвится, когда сервер слушает                                                          |
| `port`                  | фактический порт (при `port: 0` — выданный ОС)                                            |
| `shutdown({ signal? })` | перестать принимать, закрыть idle, довести in-flight, по таймауту — прибить. Идемпотентен |
| `stats()`               | `{ connections, inFlight }` — для метрик и тестов                                         |

Новое приложение:

```bash
npm create angarika-backend my-app
cd my-app && npm install && npm run dev
```

## Знакомость API

| Если вы знаете | В Angarika                                                                   |
| -------------- | ---------------------------------------------------------------------------- |
| Fastify        | `app.post('/users', { body, guards, handler })` — конфиг-объект вместо хуков |
| Hono           | `ctx.json()` / `ctx.text()`, `middleware(ctx, next)`                         |
| Express        | `app.use()`, но без `req`/`res` — Web `Request`/`Response`                   |

**Fetch-совместимость:** ядро работает на стандартных `Request`/`Response`
(`app.fetch(Request) → Response`), поэтому middleware, написанный на Web API,
переносится между рантаймами и тестами без адаптера.

## Логирование

```ts
import { stderrLogger } from '@angarika/backend-node';

const app = createApp({ logger: stderrLogger({ level: 'info' }) });
```

- одна JSON-строка на запрос в stderr: `method`, `path`, `status`,
  `durationMs`, `requestId`, `channel`;
- уровень из статуса (`≥500 → error`, `≥400 → warn`, иначе `info`);
- MCP-вызовы видны тем же логом с `channel: 'mcp'`;
- заголовков, токенов и тел в логах нет по построению — поля из явного списка.

Детали и скоуп — `docs/logging.md`.

## Быстрый режим

По умолчанию `listen()` работает через настоящий `Request`/`Response` — это
переносимый контракт. Если важна скорость, включи `fast`:

```ts
listen(app, { port: 3000, fast: true });
```

Что меняется: адаптер передаёт ядру лёгкий объект вместо `Request`, а ядро отдаёт
`RawResponse` (строку + заголовки), которую адаптер пишет в сокет напрямую — без
лишнего `Response` и чтения его потока. На бенчмарке это даёт +70–80 % на JSON.

Ограничение: в быстром режиме `ctx.request` — не полный `Request`. `url`, `method`,
`headers.get/has`, `text()` работают, но `clone()`, `formData()`, `signal` и прочее —
нет. Поэтому режим опционален, а не по умолчанию.

## Стриминг

`RawResponse.body` — это `string | Uint8Array | AsyncIterable<Uint8Array> | null`.
Хендлер может вернуть `Response` с потоком, и транспорт отправит его чанками,
не собирая в памяти: файлы, SSE, проксирование.

```ts
app.get('/export', () => {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for await (const row of queryRows()) controller.enqueue(encode(row));
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/csv' } });
});
```

Для потокового ответа `Content-Length` не ставится (chunked), backpressure
соблюдается: если сокет не принимает, запись ждёт `drain`.

## Валидация

Схемы — на роуте, по стандарту **Standard Schema V1** (zod, valibot, arktype,
superstruct — без адаптеров под каждую библиотеку):

```ts
import { z } from 'zod';

app.post('/users', {
  body: z.object({ email: z.string().email(), age: z.number().min(18) }),
  handler: (ctx) => {
    // ctx.body уже проверен и типизирован схемой
  },
});
```

- валидация выполняется **после middleware и до хендлера**: auth отвечает 401
  раньше, хендлер не может получить невалидные данные;
- **типы выводятся из схем**: `ctx.body` и `ctx.input.query`/`ctx.input.headers`
  получают тип выходного значения схемы (Standard Schema), касты не нужны;
- невалидный вход — **400** с `issues` и `requestId` в едином формате ошибок;
- **sync-only** в декларативном режиме: async-схема даёт понятную ошибку 500
  (`async_schema`), а не тихое ветвление в горячем пути;
- `body` не указан — тело не валидируется (бинарные и «сырые» запросы работают);
- `query` и `headers` валидируются в `ctx.input.query` / `ctx.input.headers`;
  ключи из `queryArrays` собираются через `getAll` (даже одно значение —
  массив), скаляры при дублях (`?a=1&a=2`) сохраняют **последний**;
  для остальных массивов остаётся `ctx.query.getAll()` в ручном `ctx.validate()`.
  `queryArrays` — единственный механизм array-query; будущий вывод из IR
  должен заполнять его, а не вводить второй формат.
- `ctx.validate(schema, value)` — ручной путь для нестандартных случаев
  (middleware, частичная проверка в хендлере);
- исполнение идёт через `ValidatorPort`: `createApp({ validator })` подменяет
  реализацию, объявления роутов не меняются — это точка для Rust/WASM.

### Инспекция роутов (IR)

`app.routes()` отдаёт карту путей, методов и схем без рантайма — один обход
trie, из которого будут питаться генератор клиента, OpenAPI, админка и MCP:

```ts
app.routes();
// [{ method: 'GET', path: '/users' },
//  { method: 'POST', path: '/users/:id', schemas: { body: UserSchema } }]
```

Форма экспериментальная; спецификация нигде не пишется руками — только роуты
со схемами.

### OpenAPI 3.1 из IR

```ts
import { generateOpenApi } from '@angarika/backend-openapi';
import { z } from 'zod';

const spec = generateOpenApi(app.routes(), {
  info: { title: 'Angarika API', version: '1.0.0' },
  // zod 4: конвертер схем в JSON Schema 2020-12 — одной строкой.
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});
```

- генератор — чистая функция над `app.routes()`, без I/O;
- WS-роуты отсекаются: их контракт живёт в `docs/ws-contract.md`;
- path-параметры описываются строками (`required: true`);
- guards → `security`, 401/403/400/500 — по реальным метаданным роута;
- схема без JSON Schema — `TypeError` с путём и полем (ограничение экспорта, не ядра).

### MCP-инструменты

```ts
import { createMcpServer, serveStdio } from '@angarika/backend-mcp';

const server = createMcpServer(app, {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
  authToken: process.env['MCP_TOKEN'], // Bearer для app.handle()
  mutations: false, // по умолчанию — только чтение
});

serveStdio(server);
```

`tools/call` выполняет роут через `app.handle()`: guards, валидация и словарь
ошибок — как у HTTP-клиента. Детали — `docs/mcp.md`.

### Комнаты (hub)

```ts
import { createHub } from '@angarika/backend-hub';

const hub = createHub();

app.ws('/chat/:room', {
  guards: [requireAuth()],
  handler: (socket, handshake) => {
    hub.join(handshake.params.room ?? 'general', socket);
    socket.onMessage((data) => hub.broadcast(handshake.params.room ?? 'general', String(data)));
  },
});
```

- guards исполняются на upgrade: без токена апгрейд отклоняется `401`;
- `Handshake.principal` — снимок на момент апгрейда;
- закрытие сокета убирает его из комнат автоматически (`onDispose`);
- `broker` по умолчанию — `LocalBroker`; сетевой брокер подключается тем же
  контрактом, когда появится вторая нода. Детали — `docs/hub.md`.

### Статика

```ts
import { serveStatic } from '@angarika/backend-static';

app.get('/assets/*', serveStatic({ root: './public' }));
app.get('/*', serveStatic({ root: './dist', spa: true })); // SPA fallback
```

- стриминг, ETag + `no-cache` по умолчанию, `304` по `If-None-Match`;
- traversal и симлинки наружу корня — `404` (realpath + префикс);
- директория → `index.html`, листинга нет; `spa: true` — fallback на
  `index.html`. Детали — `docs/static.md`.

### Клиент из IR

```ts
import { generateClient, writeClient } from '@angarika/backend-client';
import { z } from 'zod';

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});
await writeClient(files, './frontend/api/generated');
```

`client.ts` / `types.ts` / `errors.ts` / `ws.ts` — самодостаточные файлы в
каталоге потребителя, без runtime-пакета. Побайтовый гейт в CI: регенерация
из актуальной схемы воспроизводит закоммиченные файлы. Живая витрина —
`demo/` (CRUD + WS + статика из одной схемы).

### Сообщения ошибок

Тексты для клиента живут в словаре и переопределяются частично:

```ts
const app = createApp({
  messages: { not_found: 'Нет такого пути' },
});
```

`defaultMessages` экспортируются из ядра; неизменённые коды остаются
дефолтными. Это сообщения для клиента, не логирование.

### Auth

```ts
import { nodeCrypto } from '@angarika/backend-node';
import { jwtAuth, signJwt } from '@angarika/backend-auth';
import { requireAuth, requireRole } from '@angarika/backend-core';

const app = createApp({ auth: jwtAuth({ key, crypto: nodeCrypto }) });

app.get('/admin', {
  guards: [requireAuth(), requireRole('admin')],
  handler: (ctx) => ({ id: ctx.principal?.id }),
});
```

- порядок: `app.use` → guards → валидация → хендлер (401 раньше 400);
- `ctx.principal` вычисляется лениво — роуты без guards не платят за `verify`;
- guards видны в IR (`{ name, roles? }`) — OpenAPI/админка/MCP читают без вызова;
- JWT HS256: `exp` обязателен, `alg` — allowlist; подпись сравнивается
  `timingSafeEqual`; `alg: none` и подмена алгоритма отклоняются.

Детали и скоуп-гейт — `docs/auth.md`.

## Границы (важно знать)

- `ctx.request` в быстром режиме — `RequestLike`, не полный `Request`.
- `ctx.text()`/`ctx.json()` возвращают `LiteResponse`: `instanceof Response` верен,
  но настоящий `Response` создаётся только при обращении к `headers`/`body`/`clone()`.
  Прямое чтение через `Object.getPrototypeOf(resp).headers` не поддерживается —
  используйте свойства объекта.
- Кэшированный 404-объект заморожен (`Object.freeze`): middleware не может дописать
  в него `details`, не испортив следующие ответы.

## WebSocket

Контракт описан в `docs/ws-contract.md`, типы — в `@angarika/backend-core`
(`SocketLike`, `SendStatus`, `UpgradeDecision`, `isValidCloseCode`).

WS-транспорт — отдельный пакет, чтобы ядро и `backend-node` оставались без
зависимостей:

```bash
pnpm add @angarika/backend-core @angarika/backend-node @angarika/backend-node-ws
```

```ts
import { upgradeWebSockets } from '@angarika/backend-node-ws';

const app = createApp();

app.ws('/chat/:room', (socket, handshake) => {
  socket.data.set('room', handshake.params.room);
  socket.onMessage((data) => socket.send(data));
});

const server = listen(app, {
  port: 3000,
  upgrade: upgradeWebSockets(app),
});
```

- Апгрейд идёт через тот же middleware-пайплайн: auth на `/chat` работает без
  спец-кода, 401 из middleware — обычный HTTP-ответ, сокет не создаётся.
- `WS` — отдельный метод в том же trie: `GET /chat` и `WS /chat` сосуществуют.
- `send()` возвращает число`SEND_OK | SEND_BACKPRESSURED | SEND_CLOSED`, а не Promise.
- записи батчатся на синхронный сегмент (cork/uncork): пакет из K сообщений
  уходит меньшим числом `writev` — на VPS K=16 даёт ×6.5 throughput;
  эхо 1:1 не выигрывает по построению.
- subprotocol выбирается из middleware через `ctx.webSocket({ subprotocol })` —
  ядро проверит, что клиент его предлагал, и пропустит в handshake только
  whitelist-заголовки.
- Забыли передать `upgrade`, а WS-роуты есть — `listen()` падает на старте
  с подсказкой, какой пакет поставить, а не падает в рантайме на первом апгрейде.
- `permessage-deflate` отключён по умолчанию (скорость и атаки на сжатые потоки),
  включается опцией.

`@angarika/backend-testing` даёт `MemoryTransport` — те же сценарии без сети:
полный путь апгрейда, детерминированный backpressure, полузакрытие и пропажа
клиента.

## Команды

```bash
pnpm install
pnpm build        # сборка всех пакетов
pnpm test         # тесты
pnpm typecheck    # проверка типов (собирает ядро, чтобы node видел его типы)
pnpm lint         # ESLint (strict + запрет console.* в пакетах)
pnpm format       # Prettier
```

## Бенчмарки

Пакет `bench` сравнивает нас с Hono, Fastify, Express и голым `node:http`.

```bash
cd bench
pnpm bench                                                # полный прогон, ~10 минут
SCENARIOS=hello,json FRAMEWORKS=angarika,bare pnpm bench   # быстрая итерация
```

Сценарии: `hello`, `json`, `params`, `deep` (100 роутов), `middleware` (×3), `post`, `404`.
Методика: `autocannon`, 100 соединений, warmup 2–4 с, 3 повтора, в таблицу идёт медиана.
Порядок ротируется, а сценарий идёт внешним циклом: фреймворки для одного запроса
меряются подряд, в одинаковых условиях.

> Цифры ниже замерены на коммите `c1e2db2`. WS-пакет в горячем HTTP-пути ничего
> не добавляет, но после следующих изменений транспорта замер стоит повторить.

Результаты (Windows, 12 ядер; клиент и сервер на одной машине, поэтому абсолютные
цифры шумят между запусками — сравнивать нужно только внутри одного прогона):

| Сценарий              | Angarika (fetch) | Angarika (fast) | Hono   | Fastify | bare   |
| --------------------- | ---------------- | --------------- | ------ | ------- | ------ |
| GET / (text)          | 8 980            | 12 424          | 21 424 | 23 088  | 23 452 |
| GET /json             | 10 272           | 18 516          | 21 388 | 22 716  | 22 964 |
| GET /users/:id        | 9 762            | 16 648          | 19 132 | 21 304  | 27 240 |
| GET /route50 (100 р.) | 10 492           | 18 552          | 21 664 | 21 404  | 23 012 |
| middleware ×3         | 10 424           | 18 260          | 19 576 | 22 676  | 22 332 |
| POST /echo (JSON)     | 8 193            | 15 066          | 15 575 | 17 267  | 17 760 |
| GET /missing (404)    | 7 906            | 12 420          | 19 456 | 21 804  | 24 724 |

Выводы:

- ядро держит 60–75 тыс. rps (см. `bench/src/micro.ts`) — вся цена в мосте Fetch API;
- быстрый режим даёт +55–85 % и по JSON/POST почти догоняет Hono;
- оставшийся разрыв — `ctx.text`/`ctx.json` (хендлер возвращает `Response`, его поток
  приходится читать) и 404.

### На VPS (2 ядра, сервер на CPU 0, клиент на CPU 1)

Чтобы клиент не конкурировал с сервером за ядро, на Linux их надо разнести:

```bash
SERVER_CPUS=0 taskset -c 1 node --import tsx src/run.ts
```

| Сценарий     | Angarika (fast) | Hono   | Express | fast/Hono |
| ------------ | --------------- | ------ | ------- | --------- |
| GET / (text) | 13 268          | 14 286 | 2 553   | ~95 %     |
| GET /json    | 13 380          | 12 386 | 2 745   | ~100 %    |
| POST /echo   | 8 693           | 8 470  | 1 823   | ~100 %    |

Express на этом стенде медленнее нас в ~5 раз (p99 15–26 мс против 2–3 мс):
стек middleware на каждый запрос и `req`/`res` без оптимизаций под горячий путь.
С Hono мы в паритете — разница в пределах шума.

### Цена валидации (VPS, одно приложение, различие только в `body:`)

| Сценарий                    | rps   |
| --------------------------- | ----- |
| POST /echo (без схемы)      | 8 653 |
| POST /validated (Zod, sync) | 8 326 |

Стоимость — около **4 %** на POST (после generics; до них было ~6 %, разница
в пределах шума ±10 %). Это ниже порога, при котором Rust-порт валидации
оправдан отдельным этапом: порт переносится к Rust-кодеку (№11).

Отдельное наблюдение: гипотеза «стриминг вместо arrayBuffer даёт +28 % на json»
**не подтвердилась** на изолированном прогоне — json дал 10 548 rps против
12 988 у Hono (81 %), как и до изменений контракта. Тот прирост был шумом.

Честный Fetch-путь на этом стенде даёт ~4.5–5 тыс. rps: цена настоящего
`Request`/`Response` на каждый запрос. Потолок самого транспорта (приложение,
которое делает только `res.end`) — 14.4–15.3 тыс. rps, то есть fast-режим
находится в 92–95 % от него.

### A/B на шумном стенде: реестр соединений

После добавления реестра соединений (для shutdown и stats) прогнали предыдущий
коммит и текущий попеременно на одном стенде. Разница не выходит за шум
(±15–20 %), знак меняется от сценария к сценарию. Арифметика подтверждает:
`Map.set/delete` — это цена на **соединение** (в бенчмарке keep-alive, их единицы),
а на запрос добавлено ~100–200 нс при 80–100 мкс обработки.

Отдельное наблюдение, которое стоит проверить на изолированном стенде: на HEAD
`json` и `post` показали +18–28 % против предыдущего коммита. Возможно, это
реальный эффект от стриминга вместо `arrayBuffer` (тело отдаётся строкой без
копии потока), но на шумном стенде подтвердить нельзя.

Инструменты диагностики:

- `bench/src/micro.ts` — стоимость ядра без HTTP;
- `bench/src/micro2.ts` — стоимость конструкторов `Request`/`Response`/`Headers`;
- `bench/src/micro3.ts` — стоимость `handle()` в fast-режиме без сети (4 мкс/запрос);
- `bench/src/diag.ts` — пошаговая стоимость Fetch-моста (один сервер, разные URL);
- `bench/src/ws-throughput.ts` — WS-эхо: 16 Б / 256 Б / 64 КБ, msg/s и MB/s;
- `bench/src/ws-profile.ts` — разбор `.cpuprofile`: receiver/sender/websocket;
- `docs/bench-ws.md` — базовая линия WS и решение по Rust-порту (отложен).
- `bench/src/profile.ts` — CPU-профиль сервера под нагрузкой (`STEP=3 pnpm tsx src/profile.ts`).

## Принципы

- **Ноль runtime-зависимостей** в ядре и транспорте.
- **Ядро не импортирует `node:*`** — поэтому работает в Bun/Deno; всё платформенное живёт в `@angarika/backend-node`.
- **Порты вместо жёстких связей**: синхронные для горячего пути (валидация, кодек, роутер), асинхронные для sidecar (очереди, БД, почта).
- **Комментарии объясняют «почему»**, а не «что»: код должен читаться без них.
- **Просто по умолчанию, гибко по требованию**: любая функция работает без настройки; опции — по мере нужды.
- **Самодостаточность пакетов**: каждый зависит только от ядра; плотность — через общий IR, а не через связность кода.
- **Зависимости: ядро — ноль, приложение — свободно**: OTel, ORM и прочее — риск приложения, не фреймворка.
- **TypeScript — потолок осознанный**: нативный код только по данным профиля, с записанными триггерами.

## Лицензия

MIT.
