# Angarika

Открытый бэкенд-фреймворк для российских приложений.

- Ядро — TypeScript, Web Fetch API (`Request`/`Response`), без зависимостей от Node.
- Порты для «тяжёлых» частей: validation, crypto, queue — сегодня TS, позже Rust/WASM и Go-sidecar.
- Никаких NestJS/Express: явные роуты, middleware и контекст.

## Пакеты

| Пакет                          | Что внутри                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `@angarika/backend-core`       | `App`, `Router`, `Context`, `HttpError`, middleware, контракты портов. Без `node:*` |
| `@angarika/backend-node`       | Транспорт `node:http` поверх стандартных `Request`/`Response`                       |
| `@angarika/backend-validation` | Свой валидатор со скомпилированными схемами (в работе)                              |
| `@angarika/backend-auth`       | JWT и middleware аутентификации (план)                                              |

Позже по той же схеме: `@angarika/frontend-*`, `@angarika/cms-*`.

## Быстрый старт

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

listen(app, { port: 3000 });
```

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
Методика: `autocannon`, 100 соединений, warmup 2–3 с, 3 повтора, в таблицу идёт медиана.

Первые результаты (Windows, 12 ядер; клиент и сервер на одной машине, поэтому абсолютные
цифры шумят между запусками — сравнивать нужно внутри одного прогона):

| Сценарий   | Angarika | Hono   | Fastify | Express | bare   |
| ---------- | -------- | ------ | ------- | ------- | ------ |
| GET /      | 9 386    | 28 240 | 27 067  | 15 318  | 27 006 |
| GET /json  | 9 154    | 24 750 | 23 502  | 13 542  | 21 461 |
| POST /echo | 8 538    | 18 443 | 16 558  | 8 735   | 17 464 |

Вывод: ядро держит 60–75 тыс. rps (см. `bench/src/micro.ts`), а по сети честный
Fetch-путь даёт около 9–10 тыс. Узкое место — не ядро, а мост Fetch API: `new Request`
на каждый запрос и запись `Response` обратно в сокет.

Быстрый режим снимает большую часть этой цены. Один прогон, одно и то же приложение:

| Сценарий       | Angarika (fetch) | Angarika (fast) | прирост |
| -------------- | ---------------- | --------------- | ------- |
| GET /json      | 10 668           | 18 424          | +73 %   |
| GET /users/:id | 10 354           | 17 504          | +69 %   |
| POST /echo     | 8 344            | 15 296          | +83 %   |

Инструменты диагностики:

- `bench/src/micro.ts` — стоимость ядра без HTTP;
- `bench/src/micro2.ts` — стоимость конструкторов `Request`/`Response`/`Headers`;
- `bench/src/diag.ts` — пошаговая стоимость Fetch-моста (один сервер, разные URL);
- `bench/src/profile.ts` — CPU-профиль сервера под нагрузкой (`STEP=3 pnpm tsx src/profile.ts`).

## Принципы

- **Ноль runtime-зависимостей** в ядре и транспорте.
- **Ядро не импортирует `node:*`** — поэтому работает в Bun/Deno; всё платформенное живёт в `@angarika/backend-node`.
- **Порты вместо жёстких связей**: синхронные для горячего пути (валидация, кодек, роутер), асинхронные для sidecar (очереди, БД, почта).
- **Комментарии объясняют «почему»**, а не «что»: код должен читаться без них.

## Лицензия

MIT.
