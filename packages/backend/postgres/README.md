# @angarika/postgres

PostgreSQL-адаптеры Angarika: `StoragePort`, `MigrationStore` и очередь
`AtLeastOnceQueuePort`/`DeadLetterQueuePort`. Пакет не зависит от `pg`:
принимает любой пул со структурным `query(text, values)` — `pg.Pool`,
`PGlite`, обёртка над существующим клиентом.

```ts
import pg from 'pg';
import { createPostgresStorage } from '@angarika/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const storage = await createPostgresStorage(pool);

await storage.set('session:1', { userId: 'u1' }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 'u1' }
```

Журнал миграций:

```ts
import { MigrationRunner } from '@angarika/db';
import { createPostgresMigrationStore } from '@angarika/postgres';

const store = createPostgresMigrationStore(pool);
await store.setup();

const runner = new MigrationRunner({ store, migrations });
await runner.migrate();
```

Транзакция идёт на отдельном соединении, если пул умеет `connect()`
(`pg.Pool`); для PGlite используется единственная сессия. DDL и запись в
`_angarika_migrations` коммитятся или откатываются вместе.

Очередь:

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

Захват — `FOR UPDATE SKIP LOCKED`, поэтому несколько процессов не берут одну
задачу. Гарантия at-least-once: после падения handler-а задача вернётся с
`attempts + 1`, после `maxAttempts` уйдёт в DLQ (`stats`, `dlqList`,
`dlqRequeue`).

## Гарантии

- значения — JSON round-trip (как у `@angarika/sqlite`): `Date` станет строкой,
  `Map`/`Set` потеряют прототип;
- TTL — `timestamptz`; просроченные ключи не видны `get`/`has`/`keys`,
  физическая чистка — `sweep()` (или `DELETE` по индексу `expires_at`);
- `keys(prefix)` сортирует по `COLLATE "C"` — порядок совпадает с SQLite и
  memory-адаптером, включая не-BMP символы;
- `createPostgresStorage` идемпотентно создаёт таблицу и индекс.

Таблица по умолчанию — `angarika_kv`, переопределяется `{ table }`.
Имя таблицы — lower_snake_case до 63 символов.

## Ограничения

- пул принадлежит приложению: пакет не закрывает его; очередь и журнал
  миграций используют его соединения.
- пул принадлежит приложению: пакет не закрывает его, а транзакцией
  управляет только `PostgresMigrationStore.transaction()`.
