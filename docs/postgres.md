# PostgreSQL: StoragePort, MigrationStore и очередь

`@angarika/postgres` — адаптеры `StoragePort`, `MigrationStore` и очереди
`AtLeastOnceQueuePort`/`DeadLetterQueuePort` поверх PostgreSQL. Пакет не
зависит от `pg`: принимает любой пул со структурным
`query(text, values)`, поэтому подходят `pg.Pool`, PGlite и обёртки над
существующим клиентом.

## Установка и подключение

```bash
npm i @angarika/postgres pg
```

```ts
import pg from 'pg';
import { createPostgresStorage } from '@angarika/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const storage = await createPostgresStorage(pool);

await storage.set('session:1', { userId: 'u1' }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 'u1' }
```

`createPostgresStorage` идемпотентно создаёт таблицу `angarika_kv` и индекс
по `expires_at`. Имя таблицы переопределяется `{ table }`; допустим
lower_snake_case до 63 символов.

## API

| Метод                        | Поведение                                                      |
| ---------------------------- | -------------------------------------------------------------- |
| `get(key)`                   | JSON-значение или `undefined`; просроченное не возвращается    |
| `set(key, value, { ttlMs })` | upsert; `ttlMs` — положительное число, иначе `RangeError`      |
| `delete(key)`                | `true`, если строка была                                       |
| `has(key)`                   | без загрузки значения                                          |
| `keys(prefix)`               | `ORDER BY key COLLATE "C"` — как SQLite/memory, включая не-BMP |
| `clear(prefix)`              | удаляет ключи с префиксом                                      |
| `sweep()`                    | удаляет просроченные; возвращает число удалённых               |

## Гарантии и ограничения

- Значения проходят JSON round-trip: `Date` станет строкой, `Map`/`Set`
  потеряют прототип — как в `@angarika/sqlite`.
- TTL хранится как `timestamptz`; просроченные ключи не видны
  `get`/`has`/`keys`, физическая чистка — `sweep()` или внешний cron.
- Пул принадлежит приложению: пакет не закрывает его, а транзакцией
  управляет только `PostgresMigrationStore.transaction()`.
- Пул принадлежит приложению: пакет не закрывает его; очередь и журнал
  миграций используют его соединения.

## Миграции

```ts
import { MigrationRunner } from '@angarika/db';
import { createPostgresMigrationStore } from '@angarika/postgres';

const store = createPostgresMigrationStore(pool);
await store.setup();

const runner = new MigrationRunner({ store, migrations });
await runner.migrate();
```

Журнал живёт в `_angarika_migrations` (переопределяется `{ table }`).
`transaction()` берёт отдельное соединение через `pool.connect()`, если пул
это умеет (`pg.Pool`); PGlite использует единственную сессию. Внутри
транзакции SQL миграции, `record` и `remove` фиксируются вместе; ошибка
откатывает и DDL.

## Очередь

```ts
import { createPostgresQueue } from '@angarika/postgres';

const queue = createPostgresQueue(pool, { visibilityTimeoutMs: 30_000 });
await queue.enqueue('mail.send', { to: 'user@example.com' });

const consumer = await queue.openConsumer(async (task) => {
  await sendMail(task.payload);
});

await consumer.stop();
await queue.close();
```

Захват — `FOR UPDATE SKIP LOCKED`: несколько процессов/потребителей не берут
одну задачу. Профиль at-least-once: падение handler-а возвращает задачу с
`attempts + 1` и backoff, после `maxAttempts` — DLQ. Доступны `stats()`,
`dlqList({ limit, cursor })`, `dlqRequeue(id)`; `dlqRequeue` клонирует запись,
оригинал остаётся в журнале.

Опции: `queue`, `visibilityTimeoutMs`, `maxAttempts`, `pollIntervalMs`,
`batchSize`, `drainTimeoutMs`, `failedTtlMs`, `now` (для тестов).

## Тесты

Контракты `describeStorageContract`, `describeMigrationStoreContract`,
`describeQueuePortContract`, `describeAtLeastOnceQueueContract` и
`describeDeadLetterQueueContract` из `@angarika/testing` прогоняются на PGlite
(WASM PostgreSQL) в тестах пакета — внешний сервер для тестов не нужен.
