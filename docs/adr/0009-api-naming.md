# ADR 0009: имена публичного API и пакетов

Статус: принято; действует для всех публичных пакетов линии 2.x и новых
пакетов 3.x. Изменения существующих имён — только по правилам deprecation
ниже.

## Контекст

Публичный API линии 3.x — 27 пакетов и 37 подпутей (после добавления
`@angarika/ui`).
Имена уже стали в основном предсказуемыми (`createQueue`, `createStorage`,
`createJwtAuth`, `createSmtpMail`), но без письменного правила снова
появляются пары вроде `jwtAuth`/`createJwtAuth`, `SmtpMail`/`createSmtpMail`
и `listen`/`serve`. Цена несогласованности — не вкусовщина: по имени нельзя
понять, это фабрика, класс, middleware или устаревший алиас, а переименование
задним числом ломает semver.

Стандарт ниже фиксирует единый язык для пакетов, функций, классов, типов,
констант и подпутей. Он не требует массово переименовывать уже выпущенный
2.x API: действующая линия получает только additive-алиасы и `@deprecated`.

## 1. Пакеты

- Имя пакета — **одно lower-case слово**: `@angarika/<word>`.
  - хорошо: `core`, `node`, `db`, `sqlite`, `auth`, `mail`, `hub`, `pwa`,
    `client`, `render`, `react`, `testing`, `openapi`, `mcp`, `websocket`,
    `approuter`, `cli`;
  - плохо: `client-generator`, `render-react`, `queue-sqlite`,
    `storage-sqlite`.
- Единственное исключение — `create-angarika`: вне scope имя является
  CLI-командой.
- Имя отражает роль или артефакт, а не деталь реализации:
  - генератор называется по результату: `client`, `openapi`, `mcp`;
  - адаптер — по технологии: `sqlite`, `node`;
  - доменный контракт — по предметной области: `db`, `mail`, `auth`.
- Имя пакета не меняется в миноре. Переименование — только major, со старыми
  именами в migration guide и, если возможно, с переходными алиасами.

`@angarika/client` — генератор клиента, а не runtime-клиент.
`@angarika/render` — React SSR-рантайм; оба имени считаются осознанными
компромиссами до следующего пересмотра major-линии.

## 2. Функции и фабрики

| Назначение                         | Формат                     | Примеры                                                                                                                     |
| ---------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Создать объект/сервис              | `create<Thing>`            | `createApp`, `createQueue`, `createStorage`, `createMigrationStore`, `createJwtAuth`, `createSmtpMail`, `createLocalBroker` |
| Создать memory-реализацию          | `createMemory<Thing>`      | `createMemoryQueue`, `createMemoryStorage`, `createMemoryMail`, `createMemoryMigrationStore`                                |
| Получить ресурс с жизненным циклом | `open<Thing>`              | `openConsumer`, `openOfflineQueue`, `openIndexedDbOfflineStore`                                                             |
| Собрать значение из конфигурации   | `build<Thing>`             | `buildManifest`, `buildServiceWorker`, `buildPages`                                                                         |
| Сгенерировать код/артефакт         | `generate<Thing>`          | `generateClient`, `generateOpenApi`, `generateTools`                                                                        |
| Объявить декларативный объект      | `define<Thing>`            | `defineCommand`, `defineConfig`, `defineFeature`                                                                            |
| Подключить политику к приложению   | `install<Thing>`           | `installCors`                                                                                                               |
| Запустить сервер/процесс           | `serve` / `start<Thing>`   | `serve`, `startMetricsServer`, `serveStdio`                                                                                 |
| Запустить операцию                 | `run<Thing>`               | `runCli`, `runMiddleware`                                                                                                   |
| Проверка                           | `is<Thing>` / `has<Thing>` | `isLogLevel`, `isValidCloseCode`                                                                                            |
| Преобразование                     | `to<Thing>` / `<thing>Of`  | `toErrorResponse`, `toRawResponse`, `checksumOf`, `operationIdOf`                                                           |
| Middleware/guard                   | lowerCamel по смыслу       | `cors`, `rateLimit`, `requireAuth`, `requireRole`, `websocket`                                                              |

В документации и примерах используется каноническое имя. В 2.x старое имя
жило как `@deprecated`-алиас; в 3.0 алиасы удалены. Примеры перехода:
`createJwtAuth` (канон) вместо `jwtAuth`, `serve` (канон) вместо `listen`,
`websocket` (канон) вместо `upgradeWebSockets`.

## 3. Классы, ошибки и типы

- Классы — `PascalCase`, существительное: `App`, `Context`, `Router`,
  `MemoryQueue`, `SqliteMigrationStore`.
- Ошибки — `<Domain>Error`: `HttpError`, `SmtpError`, `RpcError`,
  `PageBuildError`; конкретные ошибки миграций: `ChecksumMismatchError`,
  `MigrationOrderError`.
- Опции конструктора/фабрики — `<Thing>Options`: `SqliteQueueOptions`,
  `SmtpMailOptions`, `JwtAuthOptions`.
- Результаты — `<Thing>Result`: `RollbackResult`, `ShutdownResult`.
- Порты — `<Thing>Port`: `QueuePort`, `StoragePort`, `MailPort`, `AuthPort`,
  `CryptoPort`.
- Профили и драйверы — по смыслу: `AtLeastOnceQueuePort`,
  `DeadLetterQueuePort`, `MigrationDriver`.
- Хендлеры/потребители — `<Thing>Handler`, `<Thing>Consumer`:
  `QueueHandler`, `QueueConsumer`, `SocketHandler`.
- Структурные тестовые копии — только в `@angarika/testing` и transport
  testing-подпутях, с суффиксом `Like`: `QueuePortLike`, `MailMessageLike`.
- В публичном API избегаем `IThing`, `TThing`, `ThingManager`, `ThingHelper`,
  `ThingService`, `ThingImpl` без явной причины.

## 4. Константы

- `UPPER_SNAKE_CASE`: `SEND_OK`, `SEND_CLOSED`, `MIGRATIONS_TABLE`,
  `MCP_PROTOCOL_VERSION`, `PAGE_MANIFEST_FILE`.
- `DEFAULT_` — значения по умолчанию: `DEFAULT_NETWORK_ONLY`,
  `DEFAULT_BLOCKED_HEADERS`.
- Префикс `PWA_` — только для PWA-рецепта: `PWA_APP_REGISTRATION`,
  `PWA_ROUTES`, `PWA_CHECK_SCRIPT`.

## 5. Подпути пакетов

Разрешённый набор категорий:

- `./feature` — необязательная привязка к `@angarika/core`
  (`db/feature`, `hub/feature`);
- `./testing` — контрактные транспортные хелперы
  (`node/testing`, `websocket/testing`);
- `./cli` — машинный рецепт для CLI (`pwa/cli`);
- `./build-pages` — отдельная build-точка (`render/build-pages`);
- `./react` — React-адаптер контракта (`@angarika/blocks/react`); ядро
  контракта остаётся без React;
- `./client` — браузерный рантайм без React (`@angarika/blocks/client`):
  гидратация островов по `data-island`; серверная часть в `./react`;
- `./rsc-client` — браузерный клиент экспериментального RSC-payload
  (`render/rsc-client`, ADR 0012): навигация по Flight-дереву; серверная
  точка остаётся в корне пакета;
- `./client-modules` — браузерный загрузчик клиентских модулей RSC
  (`render/client-modules`, ADR 0012): гидратация `'use client'` по
  `manifest.client.modules`; серверная часть — в корне;
- `./ui.css` — только CSS-ассеты UI-кита (`ui/ui.css`); JS-код в этот
  подпуть не кладётся;
- `./package.json`.

Новые подпути вводятся как `lower-kebab-case`, с явной ролью и обновлением
`scripts/check-naming.mjs`. Произвольные deep-import из `dist` запрещены.
`@angarika/pwa/cli` экспортирует сырые `PWA_*_TEMPLATE` временно, до 3.0:
они помечены `@deprecated`, для рецепта используется `pwaFiles()`.

## 6. Deprecation и semver

- Старое имя остаётся тонким алиасом с JSDoc `@deprecated`: указаны
  каноническое имя, причина и версия удаления.
- Удаление — только в следующем major; в миноре добавляем каноническое имя
  и `@deprecated`-алиас.
- В `docs/migration-*.md` есть строка «было → стало».
- `pnpm check:public-api` видит добавление, удаление именем и изменение
  сигнатур `.d.ts`; `pnpm check:naming` охраняет имена пакетов и подпутей.
- В 3.0 удалены: `jwtAuth`, `listen`, `upgradeWebSockets`, PWA-helper'ы
  (`computeBackoff`, `classifyResponse`, `filterHeaders`, `parseRetryAfter`,
  `generateRequestId`) и сырые PWA-шаблоны (`PWA_*_TEMPLATE`, `PWA_OFFLINE_HTML`).

## 7. Чек-лист нового публичного экспорта

1. Определить роль: фабрика, класс, тип, константа, middleware или ошибка.
2. Выбрать имя по таблицам выше; проверить, нет ли уже канонического имени.
3. Проверить подпуть: корень или одна из разрешённых категорий.
4. Если это переименование — добавить каноническое имя, `@deprecated`-алиас,
   строку migration guide; не удалять старое в миноре.
5. Обновить golden API (`node scripts/check-public-api.mjs --update`) и
   API reference (`node scripts/api-reference.mjs --update`).
6. Запустить `pnpm check:naming`, `pnpm check:public-api`, `pnpm verify` и
   коротко описать решение в PR/ADR.

## Последствия

- Публичная поверхность становится предсказуемой без чтения реализаций.
- CI ловит нарушения имён пакетов и подпутей до релиза.
- Уже выпущенные имена не ломаются: изменения идут через deprecation-окно.
- Вопросы вкуса (например, `Metrics` vs `PrometheusMetrics`) не решаются
  задним числом без нового major и отдельного ADR.
