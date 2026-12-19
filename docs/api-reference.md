# Angarika API reference

Справочник публичных точек входа. Подробные сигнатуры и примеры — в README
пакета и JSDoc рядом с типом; `exports` каждого пакета — машинная граница
публичного API (см. `pnpm check:packages`).

## Core и транспорт

| Пакет                   | Публичные точки входа | Назначение                                                                                                 |
| ----------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `@angarika/core`        | `.`                   | `createApp`, `App`, `Context`, `HttpError`, `defineFeature`, `FeatureDefinition`, middleware, guards, IR   |
| `@angarika/node`        | `.`                   | `serve`/`listen`, `ListenHandle`; `ready()` стартует фичи, `shutdown()` дренирует HTTP и вызывает `stop()` |
| `@angarika/websocket`   | `.`                   | WebSocket-транспорт и `websocket(app)` для `serve()`                                                       |
| `@angarika/file-server` | `.`                   | `serveStatic`                                                                                              |
| `@angarika/cors`        | `.`                   | CORS middleware                                                                                            |
| `@angarika/metrics`     | `.`                   | Prometheus-метрики и `startMetricsServer`                                                                  |

## Возможности и адаптеры

| Пакет                      | Публичные точки входа | Назначение                                                                                          |
| -------------------------- | --------------------- | --------------------------------------------------------------------------------------------------- |
| `@angarika/queue`          | `.`, `./feature`      | `QueuePort`, профили at-least-once/DLQ, `QueueConsumer`, memory-очередь; `createQueueWorkerFeature` |
| `@angarika/queue-sqlite`   | `.`                   | durable `SqliteQueue` (at-least-once + наблюдаемый DLQ)                                             |
| `@angarika/storage`        | `.`                   | `StoragePort` и memory KV                                                                           |
| `@angarika/storage-sqlite` | `.`                   | SQLite KV-адаптер                                                                                   |
| `@angarika/migrations`     | `.`, `./sqlite`       | `MigrationRunner`, `Migration`; SQLite-драйвер `SqliteMigrationStore`                               |
| `@angarika/rate-limit`     | `.`                   | rate-limit порт и memory-адаптер                                                                    |
| `@angarika/mail`           | `.`                   | `MailPort` и SMTP-отправка                                                                          |
| `@angarika/auth`           | `.`                   | `AuthPort`, JWT HS256-провайдер                                                                     |

## Платежи и биллинг

| Пакет                | Публичные точки входа | Назначение                                                                                                                      |
| -------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `@angarika/payments` | `.`                   | `PaymentProvider`, memory- и YooKassa-провайдеры, HMAC-вебхуки; `createPaymentWebhookRoute` (структурный контекст)              |
| `@angarika/payments` | `./http`              | Angarika-привязка вебхука, `createPaymentWebhookFeature`, `requirePaymentProvider` с `HttpError`                                |
| `@angarika/payments` | `./testing`           | `describePaymentEventConsumerContract`                                                                                          |
| `@angarika/billing`  | `.`                   | доменный `createBilling({ store, provider })`, `BillingStore`, `BillingError`, memory-store; compat-обёртка старой SQLite-формы |
| `@angarika/billing`  | `./sqlite`            | `createSqliteBillingStore`                                                                                                      |
| `@angarika/billing`  | `./http`              | invoice/payment/admin routes, `createBillingFeature`                                                                            |
| `@angarika/billing`  | `./testing`           | `describeBillingStoreContract`                                                                                                  |

## Домены и рендеринг

| Пакет                    | Публичные точки входа | Назначение                                                          |
| ------------------------ | --------------------- | ------------------------------------------------------------------- |
| `@angarika/hub`          | `.`, `./feature`      | комнаты/broadcast; `createHubFeature` с `drainHistory()` в `stop()` |
| `@angarika/render-react` | `.`, `./build-pages`  | SSR page handler, layouts, markdown, сборка `app/`                  |
| `@angarika/pwa`          | `.`                   | манифест, service worker, cache-режимы                              |
| `@angarika/react`        | `.`                   | React-провайдер и хуки с `AbortSignal`                              |
| `@angarika/vue`          | `.`                   | Vue-плагин и хуки с `AbortSignal`                                   |

## Генераторы, тестирование, инструменты

| Пакет                        | Публичные точки входа | Назначение                                                                                        |
| ---------------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `@angarika/client-generator` | `.`                   | типизированный client из IR                                                                       |
| `@angarika/openapi`          | `.`                   | OpenAPI 3.1 из IR                                                                                 |
| `@angarika/mcp`              | `.`                   | MCP tools/server из IR                                                                            |
| `@angarika/testing`          | `.`                   | контракт-сьюты storage, rate-limit, queue и профилей; memory-транспорт                            |
| `@angarika/cli`              | `bin angarika`, `.`   | `new`, `dev`, `build`, `start`, `doctor`, `route:list`, `generate:*`, `add`, `db:*`, `queue:work` |
| `create-angarika`            | `bin create-angarika` | каркас проекта с `angarika.config.ts`, app/server, тестом и скриптами                             |

## Feature lifecycle

`app.mount(feature, deps)` монтирует маршруты (HTTP и WS), `app.start()` /
`app.stop()` управляют lifecycle, `app.health()` агрегирует health,
`app.featureMigrations()` возвращает декларации. Владелец переданных
адаптеров — хост; фича закрывает только созданные ею consumer/timer/subscription.
См. [ADR 0008](adr/0008-feature-mount.md) и [составную архитектуру](design/composable-architecture.md).
