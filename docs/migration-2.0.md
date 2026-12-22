# Миграция на Angarika 2.0

Версия 2.0 — сознательная точка разрыва после консолидации публичных пакетов.
Все пакеты публикуются одной группой **2.0.0**; смешивать 1.x и 2.x в одном
приложении не следует. Пакеты 1.22.1 остаются в npm, но новые имена и
исправления получает только линия 2.x.

## Что изменилось

| Было в 1.22.1                                                  | Стало в 2.0                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `@angarika/cors`                                               | `@angarika/core`: `cors`, `installCors`                                     |
| `@angarika/rate-limit`                                         | `@angarika/core`: `rateLimit`, `MemoryRateLimit`, `createMemoryRateLimit`   |
| `@angarika/metrics`                                            | `Metrics` — из `@angarika/core`, `startMetricsServer` — из `@angarika/node` |
| `@angarika/file-server`                                        | `@angarika/node`: `serveStatic`, `resolvePath`                              |
| `@angarika/queue-sqlite`, `@angarika/storage-sqlite`           | `@angarika/sqlite`: `createQueue`, `createStorage`                          |
| `@angarika/migrations/sqlite`                                  | `@angarika/sqlite`: `createMigrationStore`                                  |
| `@angarika/storage`, `@angarika/queue`, `@angarika/migrations` | `@angarika/db`                                                              |
| `@angarika/client-generator`                                   | `@angarika/client`                                                          |
| `@angarika/render-react`                                       | `@angarika/render`                                                          |
| `@angarika/billing`, `@angarika/payments`                      | вне публичного набора; подключаются из приватного контура                   |

Пакеты 2.0: `core`, `db`, `sqlite`, `node`, `node-ws` (`@angarika/websocket`),
`auth`, `mail`, `hub`, `openapi`, `mcp`, `client`, `testing`, `react`,
`render`, `pwa`, `cli` и `create-angarika`.

> В 2.2 Vue-адаптер (`@angarika/vue`) удалён: UI строится на React
> (`@angarika/react`). Пакет 2.1 остаётся в npm с пометкой deprecated.

## Импорты

```ts
// 1.x
import { installCors } from '@angarika/cors';
import { createMemoryRateLimit } from '@angarika/rate-limit';
import { Metrics } from '@angarika/metrics';
import { createSqliteQueue } from '@angarika/queue-sqlite';
import { createMemoryStorage } from '@angarika/storage';
import { MigrationRunner } from '@angarika/migrations';
import { generateClient } from '@angarika/client-generator';
import { createPageHandler } from '@angarika/render-react';

// 2.0
import { installCors, createMemoryRateLimit, Metrics } from '@angarika/core';
import { startMetricsServer } from '@angarika/node';
import { createQueue } from '@angarika/sqlite';
import {
  createMemoryStorage,
  createMemoryQueue,
  MigrationRunner,
  type StoragePort,
  type QueuePort,
} from '@angarika/db';
import { generateClient } from '@angarika/client';
import { createPageHandler } from '@angarika/render';
```

Привязка воркера очереди к ядру теперь необязательный подпуть:

```ts
import { createQueueWorkerFeature } from '@angarika/db/feature';
```

SQLite-фабрики принимают `path` (как и раньше у `createStorage` /
`createMigrationStore`); `createQueue` дополнительно понимает `filename` как
совместимый алиас.

Корень `@angarika/db` не зависит от `@angarika/core`; `core` объявлен
необязательным peer только для `./feature`. `@angarika/sqlite` зависит от
контрактов `@angarika/db`, а не от ядра.

У девяти пакетов `@angarika/*` ядро объявлено обязательным peer'ом (без
`peerDependenciesMeta.optional`). Если в проекте выключена автоустановка
peer'ов (`auto-install-peers=false` в pnpm, настройки yarn, `--legacy-peer-deps`),
`npm i @angarika/auth` не поставит `@angarika/core` автоматически — добавьте
его в зависимости явно.

Платформенная граница: `@angarika/db` и `@angarika/sqlite` требуют
**Node.js >= 24**. Корень `db` использует `node:fs`/`node:crypto`/`node:path`
для миграций и не рассчитан на edge/browser; `sqlite` дополнительно требует
встроенный `node:sqlite`. Автономность `db` относится к независимости от
`@angarika/core`, а не к работе вне Node.

### Порты

Типы `QueuePort`, `QueueTask`, `QueueHandler`, `QueueErrorHandler`,
`QueueConsumeOptions`, `StoragePort` и `StorageSetOptions` больше не
экспортируются из `@angarika/core`. Импортируйте их из `@angarika/db`.
Старые структурные копии в `@angarika/testing` остаются тестовыми helper-ами,
а не публичным контрактом.

`MailPort` и `MailMessage` теперь принадлежат `@angarika/mail`; ядро больше
не экспортирует типы почты. `@angarika/mail` не требует `@angarika/core`.

Утилиты `encodeBase64Url`/`decodeBase64Url` перенесены из ядра в
`@angarika/auth` и экспортируются из его корня. JWT-пакет больше не требует
`@angarika/core`; его структурные порты совместимы с типами ядра, что
проверяется type-level тестом.

`CryptoPort` больше не экспортируется ядром: владелец контракта —
`@angarika/node` (там же реализация `nodeCrypto`). Auth-пакет использует
структурный тип и совместим с ним без импорта node в рантайме.

Корень `@angarika/hub` не требует ни `@angarika/core`, ни `@angarika/db`:
пакет использует структурные типы сокета/логгера и `HubStoragePort` (минимум
`get`/`set`/`keys` — подходит memory/SQLite-адаптер или свой). `@angarika/core`
остаётся необязательным peer только для
`@angarika/hub/feature`.

## CLI и шаблоны

CLI 2.0 и шаблон `create-angarika` ищут только новые имена пакетов:
`db:*` — `@angarika/db` + `@angarika/sqlite`, `queue:work` — `@angarika/sqlite`,
`pages:build` — `@angarika/render`, `generate:client` — `@angarika/client`.
Совместимых алиасов для старых имён в 2.0 нет.

Порядок обновления проекта:

1. Обновите CLI и `@angarika/*` в зависимостях до `^2.0.0`.
2. Замените пакеты и импорты по таблице выше; при использовании нового
   шаблона пересоздайте зависимости из `package.json` шаблона.
3. Запустите `angarika doctor` и команды `generate:*`, `db:*`, `queue:work`,
   `pages:build`, чтобы убедиться, что установлены нужные новые имена.
4. Удалите старые пакеты из `package.json`/lockfile — они больше не
   используются CLI и не должны оставаться в графе зависимостей.

Сообщения CLI о недостающем пакете теперь не навязывают конкретный
пакетный менеджер: установите пакет как обычную зависимость (или
dev-зависимость) проекта своим менеджером.

## Совместимость и срок поддержки

- 1.22.1 — последний публичный релиз прежней структуры. Критические
  исправления в старых именах не выходят; старые пакеты в npm будут
  помечены как deprecated.
- 2.0.0 — lockstep-релиз всей публичной группы. Версии пакетов должны
  совпадать; `workspace:^` внутри монорепы и шаблоны ориентируются на 2.0.
- Для приложений на 1.x, которым нужен плавный переход, зафиксируйте CLI 1.x
  вместе со старыми пакетами или сразу переходите на 2.0 по этой инструкции.
- Приватные модули billing/payments не входят в 2.0 и не должны
  импортироваться из публичных имён 1.x.
