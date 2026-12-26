# @angarika/sqlite

Официальные адаптеры Angarika на встроенном `node:sqlite` (Node ≥ 24).
CI-проверка `check:node-sqlite` следит, чтобы `node:sqlite` не печатал
`ExperimentalWarning` и `engines.node` оставался `>=24`.
Пакет технологический: контракты очереди, KV-хранилища и миграций
(`QueuePort`, `StoragePort`, `MigrationRunner`/`MigrationStore`) остаются в
`@angarika/db`, а здесь находятся их SQLite-реализации: `createQueue`,
`createStorage` и `createMigrationStore`.

```ts
import { createQueue, createStorage, createMigrationStore } from '@angarika/sqlite';

const queue = createQueue({
  path: './data/queue.sqlite',
});

const storage = createStorage({
  path: './data/app.sqlite',
});

const migrations = createMigrationStore({
  path: './data/app.sqlite',
});
```

Все три фабрики принимают `path`; у `createQueue` имя `filename` осталось
совместимым алиасом 2.0.

Функции независимы: можно использовать только очередь, только KV-хранилище,
только драйвер миграций или любую комбинацию. Все они открывают собственное
соединение `node:sqlite`; владелец закрывает его через `close()`.

- `createQueue` — durable at-least-once очередь: visibility, retry/backoff,
  DLQ, stats, graceful stop потребителя.
- `createStorage` — JSON key-value с TTL, WAL, `busy_timeout`.
- `createMigrationStore` — транзакционный `MigrationStore` для
  `@angarika/db`: checksum, строгий порядок, rollback.

SQLite синхронный: операции блокируют event loop. Это официальный выбор для
локального и single-node развёртывания; для нескольких инстансов и
конкурентной записи используется отдельный адаптер PostgreSQL.

MIT © Angarika contributors
