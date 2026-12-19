# ADR 0008: `defineFeature` + `mount` — контракт фичи из инвентаризации

Статус: принято; контракт `defineFeature`/`mount` и публичные пилоты
queue-worker, hub реализованы 2026-12-19. Billing- и payments-пилоты
перенесены в приватные пакеты и в публичный репозиторий не входят.

> **Граница документа.** Здесь описана только необязательная привязка
> автономного модуля к `@angarika/core`. То, как сам модуль используется без
> ядра, какой контракт он реализует и чем заменяется, определяет
> [составная архитектура](../design/composable-architecture.md). Фича не
> является способом поставки библиотеки и не должна делать её зависимой от
> Angarika.

## Контекст

[ADR 0001](0001-ports-second-adapter.md) требует второй реальный адаптер до
введения порта. Для `defineFeature` это означает: сначала выписать, что уже
повторяется от приложения к приложению, и только потом проектировать
интерфейс. Исторически пилоты — **billing** (фоновый lifecycle: poll, queue
worker, start/stop, health) и **payments-webhook** (аддитивные маршруты,
rawBody, зависимости без lifecycle); оба теперь приватные модули. Публичную
проверку дают `queue-worker` и `hub` (дренаж без собственных маршрутов).

## Инвентаризация точек монтирования

Каждая строка фиксирует пять измерений: что хост делает руками; что
повторяется и является кандидатом на перенос; что уникально и остаётся у хоста;
порядок зависимостей/lifecycle; health.

### Billing (приватный модуль, историческая инвентаризация)

Точки: `demo/backend/billing.ts` `createDemoBillingRuntime`,
`demo/backend/server.ts`, `packages/backend/billing/src/http.ts`.

Код billing, demo и HTTP-привязка находятся вне публичного репозитория.
Раздел сохранён как обоснование контракта `defineFeature`.

- **Руками хоста:** `mkdir` каталогов; `MigrationRunner` +
  `createSqliteMigrationStore` для `billingMigrations` (`002` + `003`); открытие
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

### Payments webhook (приватный модуль, историческая инвентаризация)

Точки: `packages/backend/payments/src/route.ts`, `endpoint.ts`,
`demo/backend/billing.ts` (`app.post('/payments/webhook', ...)`).

Код payments, HTTP-привязка и demo находятся вне публичного репозитория.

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

export interface FeatureDefinition<Deps extends object> {
  /** Только для диагностики; по имени ничего не ищется и не разрешается. */
  readonly name: string;
  create(deps: Deps): FeatureInstance;
}

export function defineFeature<Deps extends object>(
  definition: FeatureDefinition<Deps>,
): FeatureDefinition<Deps>;
```

Реализация расширяет `FeatureRoute` дискриминированным вариантом `method: 'WS'`
(handler — `SocketHandler`, optional `messages`); HTTP-маршруты сохраняют
`rawBody`/`description`.

`app.mount(feature, deps)` получает обычный объект зависимостей: адаптеры,
сервисы и колбэки хоста. Строковых имён сервисов, service locator и
автоматического разрешения зависимостей нет. Если фиче нужен сервис другой
фичи, хост получает этот объект явно и монтирует производителя первым.

`app.start()` запускает фичи в порядке монтирования; `app.stop()` —
в обратном, идемпотентно, дожидаясь работы, которую запустила сама фича.
Отдельного `dependsOn` нет: явная зависимость-объект уже видна в коде хоста,
а второй граф порядка по строкам только дублировал бы её. Ошибка `start`
откатывает уже запущенные фичи. Маршруты регистрируются сразу при mount и
additive; существующие `app.get/post/use` не меняются. `serve()` остаётся
HTTP-транспортом, но `handle.ready()`/`shutdown()` интегрируются с App
lifecycle: start фич до готовности, после HTTP drain — stop в обратном
порядке. Без смонтированных фич поведение существующих приложений не меняется.

### Владение и остановка

- Фича владеет только тем, что создала сама: подписками, таймерами,
  циклом poll, внутренними буферами. Она обязана остановить их в `stop()` и
  дождаться уже начатой работы.
- Полученные в `deps` адаптеры и сервисы — чужие. Фича не закрывает их,
  даже если это удобно для демо. Адаптер закрывает создавший его хост после
  `app.stop()`.
- `health()` — диагностический отчёт для хоста. Ядро не обязано само
  публиковать его по HTTP и не выводит из `degraded` автоматических
  жизненных решений.
- Миграции из `migrations` — только декларации. Их применяет хост явным
  раннером до `start`; `mount` не исполняет SQL.

### Предусловие для очереди (контракт реализован)

Прежний `QueuePort` не позволял корректно остановить потребителя, не закрыв
весь адаптер: `consume()` разрешался после `close()`. Теперь
`@angarika/queue` возвращает handle потребителя через `openConsumer()`:
у него есть `done` и идемпотентный `stop()`, который прекращает новые
захваты и дожидается in-flight только этого потребителя. `close()` остаётся
у владельца адаптера. Старый `consume()` сохранён как deprecated-обёртка
1.x. Memory и SQLite проходят общий базовый сьют; at-least-once и DLQ —
отдельные профили с отдельными сьютами.

Это архитектурное предусловие, а не деталь реализации billing; подробности —
в разделе 6.3
[составной архитектуры](../design/composable-architecture.md#63-consumer--отдельный-ресурс-от-адаптера).
Сама реализация `defineFeature`/`mount` этим шагом не начинается.

### Пилотная раскладка

- **billing feature** получает доменный сервис с его `BillingStore`,
  `provider`, очередь и host-политику (`customerId`, `canAccessInvoice`,
  `admin`, `onOutboxEffect`). Маршруты и декларация миграции остаются
  привязкой. `start()` получает handle consumer и запускает outbox-poll;
  `stop()` останавливает только этот consumer и poll и ждёт их in-flight.
  Очередь, хранилище и соединение с БД принадлежат хосту и закрываются
  после `app.stop()`. health проверяет доступность store и состояние
  собственных consumer/poll, отдаёт dead-счётчик.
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
- владение и закрытие переданных извне адаптеров, БД и очередей;
- зависимость доменного модуля от `@angarika/core` ради возможности
  смонтировать его как фичу;
- глобальные middleware, порядок middleware приложения, HTTP listen/порт;
- scheduler/cron, tenant-сессии и фоновые платформенные сервисы;
- применение SQL внутри core: фича только объявляет миграции, раннер и
  адаптер остаются явными зависимостями;
- автоматическое версионирование/публикация пакетов.

## Реализация (2026-12-19)

- Core: `defineFeature`/`FeatureInstance`/`FeatureRoute`/`FeatureMigration` в
  `feature.ts`; `App.mount(feature, deps)` регистрирует routes сразу,
  повторный mount и mount после start отклоняются. `App.start()` стартует
  фичи в порядке монтирования, ошибка откатывает уже запущенные;
  `App.stop()` идёт в обратном порядке, идемпотентен и агрегирует ошибки
  stop. `App.health()` возвращает худший статус, checks по именам фич и
  `details.features` с полными отчётами; `App.featureMigrations()` — только
  декларации.
- `@angarika/node`: `handle.ready()` ждёт `app.start()`, а `shutdown()`
  после HTTP drain вызывает `app.stop()`.
- Приватный billing-модуль использует тот же контракт: `start()` открывает
  свой `queue.openConsumer()` и запускает poll, `stop()` останавливает их и
  ждёт in-flight; store/queue/provider принадлежат хосту и не закрываются.
  Его код и фичевая привязка не входят в публичный репозиторий.
- Приватный payments-модуль использует тот же контракт: один
  `POST /payments/webhook` с `rawBody: true`, без lifecycle. Его код и
  HTTP-привязка не входят в публичный репозиторий.
- Queue worker: `createQueueWorkerFeature()` из `@angarika/queue/feature`;
  `start()` открывает consumer, `stop()` отпускает только свой handle и ждёт
  in-flight; очередь не закрывается.
- Hub: `createHubFeature()` из `@angarika/hub/feature`; опционально монтирует
  WS-маршрут через `webSocket: { path, handler, messages? }`; `stop()` ждёт
  `hub.drainHistory()`. Handler/бизнес-логика и соединения остаются у хоста.
- Совместный тест публичных пилотов (queue-worker + hub) в одном приложении
  подтверждает критерий 2 `framework-finish.md`; billing- и payments-пилоты
  проверяются в приватных репозиториях.

## Semver и последствия

`app.mount`, `FeatureDefinition`, `FeatureInstance` — additive API Framework
1.x; существующие приложения без mount не платят за lifecycle. Release-группы
не фиксируем до стабилизации контракта (см.
[`framework-finish.md`](../design/framework-finish.md)): пилоты могут изменить
структуру точек входа. Публичные пилоты queue-worker + hub и приватные
billing- и payments-пилоты прошли; контракт готов к реализации остальных
крупных пакетов. Независимые
версии контрактов и пакетов — цель после этой
стабилизации, см.
[составную архитектуру](../design/composable-architecture.md#8-версии-и-полный-набор).
