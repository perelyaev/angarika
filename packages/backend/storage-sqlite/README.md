# @angarika/storage-sqlite

SQLite `StoragePort` on the built-in `node:sqlite`: data survives restarts,
with no external infrastructure and no runtime dependencies.

## Install

```bash
npm i @angarika/storage-sqlite
```

## Example

```ts
import { createSqliteStorage } from '@angarika/storage-sqlite';

const storage = createSqliteStorage({ path: './data/app.sqlite' });

await storage.set('session:1', { userId: 7 }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 7 }
```

TTL, `keys(prefix)`, `clear(prefix)`, and sweep behave like the memory adapter.
Values go through a JSON round-trip: `Date` → string, `Map`/`Set`/classes lose
their prototype, `undefined` fields disappear. The driver is synchronous; for
large values use chunks or handle them on the caller side.

## Migration store

The package also ships the SQLite driver for `@angarika/migrations`:
`createSqliteMigrationStore` implements the `MigrationStore` port with the
`_angarika_migrations` table, one transaction per migration, and a read-only
mode that never creates the database file.

```ts
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
```

Docs: https://angarika.ru · `docs/storage-sqlite.md` and `docs/migrations.md`

MIT © Angarika contributors
