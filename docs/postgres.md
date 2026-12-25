# PostgreSQL: StoragePort

`@angarika/postgres` — адаптер `StoragePort` поверх PostgreSQL. Пакет не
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
- Пул принадлежит приложению: пакет не закрывает его и не управляет
  транзакциями.
- Это только `StoragePort`; очередь и журнал миграций остаются в
  `@angarika/sqlite` до отдельных PostgreSQL-адаптеров.

## Тесты

Контракт `describeStorageContract` из `@angarika/testing` прогоняется на
PGlite (WASM PostgreSQL) в `packages/backend/postgres/src/storage.test.ts` —
внешний сервер для тестов не нужен.
