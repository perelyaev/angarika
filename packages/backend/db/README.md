# @angarika/db

Контракты работы с данными и их memory-эталоны. Пакет не зависит от ядра и
не выбирает технологию хранения — конкретные реализации поставляют адаптеры
(`@angarika/sqlite`, будущие PostgreSQL/Redis-адаптеры).

> **Платформа:** Node.js `>=24`. Корень использует `node:fs`,
> `node:crypto` и `node:path` для discovery/checksum миграций, поэтому не
> предназначен для edge/browser-окружений. «Автономность» здесь означает
> независимость от `@angarika/core`, а не независимость от Node. SQLite-адаптер
> дополнительно требует встроенный `node:sqlite`; его статус в используемой
> версии Node смотрите в официальной документации.

```ts
import {
  createMemoryQueue,
  createMemoryStorage,
  MigrationRunner,
  type StoragePort,
  type QueuePort,
} from '@angarika/db';
```

В корне:

- `StoragePort`, `createMemoryStorage`, `MemoryStorage` — KV с TTL;
- `QueuePort` и профили at-least-once/DLQ, `createMemoryQueue`, `MemoryQueue`;
- `MigrationRunner`, `Migration`, `MigrationStore`, `discoverMigrations`,
  `discoverSeeds`, ошибки и checksum-утилиты.

## Привязка к Angarika

`createQueueWorkerFeature` требует `@angarika/core` и поэтому живёт за
отдельной точкой входа:

```ts
import { createQueueWorkerFeature } from '@angarika/db/feature';
```

Корневой импорт ядро не загружает; `@angarika/core` объявлен необязательным
peer. SQLite-адаптеры находятся в `@angarika/sqlite`:

```ts
import { createQueue, createStorage, createMigrationStore } from '@angarika/sqlite';
```

MIT © Angarika contributors
