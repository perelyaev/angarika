# @angarika/postgres

PostgreSQL-адаптер `StoragePort` для Angarika. Пакет не зависит от `pg`:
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

- это только `StoragePort`; очередь и журнал миграций остаются в
  `@angarika/db`/`@angarika/sqlite` до отдельных адаптеров;
- пул принадлежит приложению: пакет не закрывает его и не управляет
  транзакциями.
