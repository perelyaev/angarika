# @angarika/backend-storage-sqlite

SQLite `StoragePort` on the built-in `node:sqlite`: data survives restarts,
with no external infrastructure and no runtime dependencies.

## Install

```bash
npm i @angarika/backend-storage-sqlite
```

## Example

```ts
import { createSqliteStorage } from '@angarika/backend-storage-sqlite';

const storage = createSqliteStorage({ path: './data/app.sqlite' });

await storage.set('session:1', { userId: 7 }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 7 }
```

TTL, `keys(prefix)`, `clear(prefix)`, and sweep behave like the memory adapter.
Values go through a JSON round-trip: `Date` → string, `Map`/`Set`/classes lose
their prototype, `undefined` fields disappear. The driver is synchronous; for
large values use chunks or handle them on the caller side.

Docs: https://angarika.ru · `docs/storage-sqlite.md`

MIT © Angarika contributors
