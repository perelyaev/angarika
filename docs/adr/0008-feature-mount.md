# ADR 0008: `defineFeature` + `mount` — контракт фичи из инвентаризации

Статус: черновик контракта на ревью, 2026-12-19.

## Контекст

[ADR 0001](0001-ports-second-adapter.md) требует второй реальный адаптер до
введения порта. Для `defineFeature` это означает: сначала выписать, что уже
повторяется от приложения к приложению, и только потом проектировать
интерфейс. Пилоты — **billing** (фоновый lifecycle: poll, queue worker,
start/stop, health) и **payments-webhook** (аддитивные маршруты, rawBody,
зависимости без lifecycle). Это два полюса; `hub` проверяет третий профиль
(дренаж без собственных маршрутов) после стабилизации контракта.

## Инвентаризация точек монтирования

Каждая строка фиксирует пять измерений: что хост делает руками; что
повторяется и является кандидатом на перенос; что уникально и остаётся у хоста;
порядок зависимостей/lifecycle; health.

### Billing (demo)

Точки: `demo/backend/billing.ts` `createDemoBillingRuntime`,
`demo/backend/server.ts`, `packages/backend/billing/src/http.ts`.

- **Руками хоста:** `mkdir` каталогов; `MigrationRunner` +
  `createSqliteMigrationStore` для `billingSchemaMigration`; открытие
  `DatabaseSync`; выбор `MemoryPaymentProvider`/секрета; создание
  `createSqliteQueue`; `createBilling`; `queue.consume`; `setInterval` с
  `pollOutbox`; монтирование 5 HTTP-маршрутов и `payments/webhook`;
  `close()` вручную чистит interval, закрывает queue, ждёт consumer и закрывает
  БД. В `server.ts` остановка: `handle.shutdown()` → `billingRuntime.close()`
  → metrics close.
- **Повторяется у любого приложения:** открытие/миграция SQLite; создание
  billing и queue; запуск consumer и outbox-poll; монтирование routes с
  `rawBody`; graceful stop в обратном порядке. Это не «5 строк `app.post`» —
  lifecycle и владение адаптерами реальные.
- **Уникально и остаётся хосту:** пути/имена файлов, env и секрет вебхука;
  `customerId(ctx)`, `canAccessInvoice(ctx, invoice)`, `admin(ctx)` и
  auth-политика demo; `onOutboxEffect`/логирование; лимит admin-роутов как
  политика; выбор конкретного провайдера/БД/очереди.
- **Lifecycle/порядок:** queue и billing должны пережить start; outbox-poll и
  consumer должны быть остановлены до закрытия БД; сейчас `close()` не
  отслеживает уже начатый `pollOnce()` — в фиче `stop()` обязан дождаться
  in-flight poll. Consumer `queue.close()` дренирует in-flight задачи.
- **Health:** сейчас у billing нет `health()`; есть `listDead()`/`listInbox()`
  и БД-состояние, а demo readiness проверяет только storage. В фиче billing
  должен декларировать health (БД доступна, consumer/poll остановлены или
  живы, dead-outbox — диагностический счётчик).

### Payments webhook

Точки: `packages/backend/payments/src/route.ts`, `endpoint.ts`,
`demo/backend/billing.ts` (`app.post('/payments/webhook', ...)`).

- **Руками хоста:** создать `PaymentProvider` (memory/YooKassa) и очередь,
  смонтировать `app.post('/payments/webhook', { handler:
createPaymentWebhookRoute(provider, { queue }), rawBody: true })`; обеспечить
  IP-фильтрацию/проксирацию вне контракта; при необходимости передать
  `onEvent`/`onError`.
- **Повторяется:** route + `rawBody: true`, передача queue как durable-приёмника,
  привязка provider; для feature — декларация маршрута и зависимостей.
- **Уникально:** конкретный provider и его секрет/таймауты; IP/network policy;
  выбор queue; логирование `onError`.
- **Lifecycle/порядок:** собственного start/stop нет; `enqueue` требует, чтобы
  queue была готова/не закрыта. При остановке HTTP сначала перестаёт
  принимать, затем зависимости (queue) закрываются в обратном порядке.
- **Health:** сейчас нет; webhook может декларировать зависимость queue как
  readiness-условие (без собственного `start`).

### Queue worker (demo + CLI)

Точки: `demo/backend/billing.ts` (`queue.consume`),
`packages/tools/cli/src/commands/queue.ts` (`queue:work`), `queue-sqlite`.

- **Руками хоста:** создать queue-adapter из конфига, загрузить handler,
  вызвать `consume`, подписаться на сигналы/`--once`, на остановке сделать
  `queue.close()` (дрейн in-flight), затем дождаться consumer-promise; CLI
  также печатает start/task/done/error/stop.
- **Повторяется:** consumer lifecycle + graceful drain + ack-after-handler;
  `queue.consume` уже инкапсулирует claim/ack, но wiring и shutdown остаются
  у хоста.
- **Уникально:** имя задачи/handler, путь и опции очереди, формат логов/exit
  code CLI, `--once`/signal policy.
- **Lifecycle/порядок:** queue.close() → await consumer; worker не должен
  принимать новый claim после сигнала; in-flight job должен завершиться или
  быть возвращён по visibility.
- **Health:** `stats()` даёт queued/reserved/dead, но общего health-контракта
  нет; `queue:work` — CLI-процесс, а не HTTP-фича.

### Hub

Точки: `packages/backend/hub/src/hub.ts`, `demo/backend/app.ts`
(`.ws('/chat')`).

- **Руками хоста:** создать hub с storage/broker/logger; смонтировать
  `app.ws('/chat', handler)`; в handler делать `join`/`broadcast`, слушать
  сообщения; на shutdown вызвать `drainHistory()`.
- **Повторяется:** создание hub и ws-route, join/broadcast lifecycle; но у hub
  нет собственного start/stop, есть только `drainHistory()`.
- **Уникально:** формат сообщений/комнат, business-логика, auth на сокете,
  политика backpressure/закрытия; hub сознательно не знает формат событий.
- **Lifecycle/порядок:** pending history writes (`drainHistory`) должны
  дождаться до закрытия storage/соединения; соединения закрываются
  транспортом/приложением. Hub — хороший третий тест `stop`/in-flight, но
  обязательный первый пилот увёл бы контракт в DI-контейнер сервисов.
- **Health:** introspection `rooms()`/`size()`, но `health()` нет; после
  контракта может декларировать pending history.

### Docs-site PWA/pages

Точки: `docs-site/server.ts`, `@angarika/pwa` (CLI `add pwa` генерирует
`registerPwa`), `@angarika/render-react`.

- **Руками хоста:** `buildManifest`/`buildServiceWorker`; ручная раздача
  `/manifest.webmanifest`, `/sw.js`, `/icons/*`, `/favicon.svg`, `/style.css`
  с MIME/cache headers; security middleware; `createPageHandler` и catch-all;
  `/healthz`; security/CSP/headers; загрузка manifest/поискового индекса.
- **Повторяется:** PWA-артефакты и корректные заголовки (в `add pwa` это уже
  делает сгенерированный `registerPwa`, но docs-site исторически собирает
  вручную); страницы/статика/health.
- **Уникально:** контент, маршруты, cache-policy/версия ассетов, поиск,
  security headers, host-процесс.
- **Lifecycle/порядок:** фонового lifecycle нет; HTTP drain делает
  `ListenHandle.shutdown`; PWA-регистрация additive-маршруты.
- **Health:** собственный `/healthz` в docs-site; в `@angarika/pwa` health нет.

## Вывод инвентаризации

Повторяющийся хост-код включает не только маршруты, но и **run lifecycle**:
миграции/открытие адаптера, consumer, poll-loop, порядок graceful stop и
health. В demo это уже вынесено в отдельный host-runtime; это подтверждает
минимальный контракт:

**фича = явные зависимости (адаптеры/порты) + routes + объявленные миграции +
start/stop + health.**

Если бы инвентаризация дала только «5 строк `app.post` + 1 миграция», контракт
был бы лишним. Этого не произошло: billing и queue-worker имеют реальный
фоновый lifecycle, а payments-webhook — реальный route/rawBody/durable-enqueue
профиль. Контракт оправдан двумя полюсами; hub остаётся третьим тестом.

## Контракт (эскиз)

```ts
export interface FeatureRoute {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly handler: Handler;
  readonly rawBody?: boolean;
  readonly description?: string;
}

export interface FeatureHealth {
  readonly status: 'ok' | 'degraded' | 'unavailable';
  readonly checks?: Readonly<Record<string, 'ok' | 'degraded' | 'unavailable'>>;
}

export interface FeatureInstance {
  readonly routes?: readonly FeatureRoute[];
  /** Только декларации; применение — через @angarika/migrations и адаптер. */
  readonly migrations?: readonly Migration[];
  start?(): Promise<void>;
  stop?(): Promise<void>;
  health?(): FeatureHealth | Promise<FeatureHealth>;
}

export interface FeatureRef {
  readonly name: string;
}

export interface FeatureDefinition<Deps extends object> extends FeatureRef {
  /** Порядок lifecycle; зависимости-адаптеры передаются в mount явно. */
  readonly dependsOn?: readonly FeatureRef[];
  create(deps: Deps): FeatureInstance;
}

export function defineFeature<Deps extends object>(
  definition: FeatureDefinition<Deps>,
): FeatureDefinition<Deps>;
```

`app.mount(feature, deps)` — явный объект зависимостей, без строковых имён и
service locator. `app.start()` запускает фичи в порядке `dependsOn`;
`app.stop()` — в обратном, идемпотентно, дожидаясь in-flight работы. Ошибка
`start` откатывает уже запущенные фичи. Маршруты регистрируются сразу при
mount и additive; существующие `app.get/post/use` не меняются. `serve()`
остаётся HTTP-транспортом, но `handle.ready()`/`shutdown()` интегрируются с
App lifecycle: start фич до готовности, после HTTP drain — stop в обратном
порядке. Без смонтированных фич поведение существующих приложений не меняется.

### Пилотная раскладка

- **billing feature** получает адаптеры `db`, `provider`, `queue` и
  host-политику (`customerId`, `canAccessInvoice`, `admin`, `onOutboxEffect`);
  объявляет `billingSchemaMigration`, маршруты `@angarika/billing/http`,
  `start()` запускает consumer + outbox-poll, `stop()` ждёт in-flight poll,
  закрывает queue и БД в обратном порядке; health проверяет готовность БД и
  consumer/poll, отдаёт dead-счётчик. Владение queue/БД в этом пилоте
  передаётся фиче явно (в demo runtime это уже делает `close()`).
- **payments-webhook feature** получает `provider` и `queue`, объявляет один
  route `/payments/webhook` с `rawBody: true`, lifecycle не имеет; queue —
  borrowed и не закрывается им. Порядок stop гарантирует, что HTTP/webhook
  перестают принимать до закрытия queue.
- **hub** — третий профиль после стабилизации: проверит `drainHistory()` как
  `stop()` in-flight без routes/migrations.

## Чего в фиче не будет (отрицательный список)

- конфигурация приложения/env, чтение секретов и генерация паролей;
- auth-политики, guards, `customerId`/`canAccessInvoice`/`admin` —
  передаются хостом как зависимости/колбэки;
- создание провайдеров, IP-фильтрация, сетевые политики и подключение внешних
  сервисов;
- DI-контейнер, service locator, строковые имена сервисов, автопоиск плагинов;
- глобальные middleware, порядок middleware приложения, HTTP listen/порт;
- scheduler/cron, tenant-сессии и фоновые платформенные сервисы;
- применение SQL внутри core: фича только объявляет миграции, раннер и
  адаптер остаются явными зависимостями;
- автоматическое версионирование/публикация пакетов.

## Semver и последствия

`app.mount`, `FeatureDefinition`, `FeatureInstance` — additive API Framework
1.x; существующие приложения без mount не платят за lifecycle. Release-группы
не фиксируем до стабилизации контракта (см.
`docs/design/framework-finish.md`): пилоты могут изменить структуру точек
входа. После pilot-тестов billing + payments-webhook и третьего hub-теста
можно считать контракт готовым к реализации остальных крупных пакетов.
