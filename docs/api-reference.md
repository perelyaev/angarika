# Angarika API reference

Справочник публичных точек входа. Точные имена и подпути — в
[api-reference.generated.md](api-reference.generated.md): файл генерируется из
`scripts/public-api.golden.json` (`pnpm check:api-reference`), где runtime-имена
сняты с dist, а type-only имена — из `.d.ts`. Подробные сигнатуры и примеры — в
README пакета и JSDoc; `exports` каждого пакета — машинная граница публичного
API (см. `pnpm check:packages`).

Правила именования пакетов, фабрик, типов, констант и подпутей —
[ADR 0009](adr/0009-api-naming.md).

## Core и транспорт

| Пакет                 | Публичные точки входа | Назначение                                                                                                                                                  |
| --------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@angarika/core`      | `.`                   | `createApp`, `App`, `Context`, `HttpError`, `defineFeature`, middleware, guards, IR; `cors`, `installCors`, `rateLimit`, `createMemoryRateLimit`, `Metrics` |
| `@angarika/node`      | `.`                   | `serve`/`listen`, `ListenHandle`, `serveStatic`, `resolvePath`, `startMetricsServer`, `nodeCrypto`/`CryptoPort`; `ready()`/`shutdown()`                     |
| `@angarika/websocket` | `.`                   | WebSocket-транспорт и `websocket(app)` для `serve()`                                                                                                        |

## Возможности и адаптеры

| Пакет                | Публичные точки входа | Назначение                                                                                               |
| -------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- |
| `@angarika/db`       | `.`, `./feature`      | `StoragePort`, `QueuePort`, memory-адаптеры, `MigrationRunner`; `./feature` — `createQueueWorkerFeature` |
| `@angarika/sqlite`   | `.`                   | `createQueue`, `createStorage`, `createMigrationStore`; SQLite-адаптеры на `node:sqlite`                 |
| `@angarika/postgres` | `.`                   | `createPostgresStorage`, `createPostgresMigrationStore`, `createPostgresQueue`; PostgreSQL-адаптеры      |
| `@angarika/redis`    | `.`                   | `createRedisStorage`, `createRedisRateLimit`, `createRedisQueue`; KV, rate limit и очередь в Redis       |
| `@angarika/mail`     | `.`                   | `MailPort`, `MailMessage` и SMTP-отправка                                                                |
| `@angarika/auth`     | `.`                   | JWT HS256 (`createJwtAuth`, `signJwt`, `verifyJwt`) и base64url-утилиты                                  |

## Администрирование

| Пакет                | Публичные точки входа | Назначение                                                                                                                                                                                          |
| -------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@angarika/settings` | `.`                   | `defineSettings`, `createSettings`, `createSqliteSettingsStore`, `createMemorySettingsStore`; типизированные runtime-настройки                                                                      |
| `@angarika/admin`    | `.`, `./feature`      | `.` — браузерный контракт, `defineAdminCommand`, `AdminCommandError`; `./feature` — `createAdmin`, `createAdminFeature`, async `Admin` API (Promise-методы), сессии, аудит, `registerSecurityAdmin` |
| `@angarika/console`  | `.`                   | `CONSOLE_ASSETS_DIR`, `CONSOLE_ASSET_FILES`, `VERSION`; готовый статический React SPA консоли                                                                                                       |

## Домены и рендеринг

| Пакет               | Публичные точки входа      | Назначение                                                                                                                                               |
| ------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@angarika/hub`     | `.`, `./feature`           | комнаты/broadcast; `createHubFeature` с `drainHistory()` в `stop()`                                                                                      |
| `@angarika/blocks`  | `.`, `./react`, `./client` | `PageDocument`, `BlockRegistry`, `defineBlock`, `validatePageDocument`; `./react` — `createReactBlockKit`, `defineIsland`; `./client` — `hydrateIslands` |
| `@angarika/render`  | `.`, `./build-pages`       | SSR page handler, layouts, markdown, сборка `app/`                                                                                                       |
| `@angarika/islands` | `.`                        | разметка `data-island` и клиентский загрузчик островов по реестру                                                                                        |
| `@angarika/html`    | `.`                        | HTML без фреймворка: `html`, `raw`, экранирование                                                                                                        |
| `@angarika/pwa`     | `.`, `./cli`               | манифест, service worker, cache-режимы; `./cli` — рецепт для `add pwa`                                                                                   |
| `@angarika/react`   | `.`                        | React-провайдер и хуки с `AbortSignal`                                                                                                                   |
| `@angarika/ui`      | `.`, `./cli`, `./ui.css`   | компоненты, CSS-токены, `cn`; `./cli` — рецепт `add ui`; React — peer                                                                                    |

## Генераторы, тестирование, инструменты

| Пакет                 | Публичные точки входа | Назначение                                                                                        |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------------- |
| `@angarika/client`    | `.`                   | типизированный client из IR                                                                       |
| `@angarika/approuter` | `.`                   | сканер `src/app`: page/layout/route, layout-цепочка и диагностика конвенции                       |
| `@angarika/openapi`   | `.`                   | OpenAPI 3.1 из IR                                                                                 |
| `@angarika/mcp`       | `.`                   | MCP tools/server из IR                                                                            |
| `@angarika/testing`   | `.`                   | контракт-сьюты storage, rate-limit, queue и профилей; memory-транспорт                            |
| `@angarika/cli`       | `bin angarika`, `.`   | `new`, `dev`, `build`, `start`, `doctor`, `route:list`, `generate:*`, `add`, `db:*`, `queue:work` |
| `create-angarika`     | `bin create-angarika` | каркас проекта с `angarika.config.ts`, app/server, тестом и скриптами                             |

## Feature lifecycle

`app.mount(feature, deps)` монтирует маршруты (HTTP и WS), `app.start()` /
`app.stop()` управляют lifecycle, `app.health()` агрегирует health,
`app.featureMigrations()` возвращает декларации. Владелец переданных
адаптеров — хост; фича закрывает только созданные ею consumer/timer/subscription.

Наблюдаемость фич: `health()` возвращает `status`, `checks` и `details`.
`queue-worker` при очереди с DLQ добавляет `details.queue` (`queued`,
`reserved`, `dead`) и `deadLetters: degraded` при `dead > 0`; сбой `stats()`
даёт `degraded` и `details.queueError`, а не зелёный статус. Readiness —
`app.health()`; liveness — `/livez` из `@angarika/node`.

См. [ADR 0008](adr/0008-feature-mount.md) и [составную архитектуру](design/composable-architecture.md).
