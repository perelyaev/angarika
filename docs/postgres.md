# PostgreSQL: StoragePort

`@angarika/postgres` — адаптеры `StoragePort` и `MigrationStore` поверх
PostgreSQL. Пакет не зависит от `pg`: принимает любой пул со структурным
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
- Очередь остаётся в `@angarika/sqlite`/`@angarika/db` до отдельного
  PostgreSQL-адаптера.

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

## Тесты

Контракт `describeStorageContract` из `@angarika/testing` прогоняется на
PGlite (WASM PostgreSQL) в `packages/backend/postgres/src/storage.test.ts` —
внешний сервер для тестов не нужен.
