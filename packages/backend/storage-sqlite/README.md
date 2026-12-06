# @angarika/backend-storage-sqlite

SQLite `StoragePort` на встроенном `node:sqlite`: данные переживают рестарт,
без внешней инфраструктуры и runtime-зависимостей.

```ts
import { createSqliteStorage } from '@angarika/backend-storage-sqlite';

const storage = createSqliteStorage({ path: './data/app.sqlite' });

await storage.set('session:1', { userId: 7 }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 7 }
```

TTL, `keys(prefix)`, `clear(prefix)` и sweep ведут себя как у memory-адаптера.
Значения проходят JSON round-trip: `Date` → строка, `Map`/`Set`/классы теряют
прототип, `undefined`-поля исчезают. Драйвер синхронный; большие значения —
через чанки или на стороне вызывающего.

Полная документация: https://angarika.ru · `docs/storage-sqlite.md`

MIT © Angarika contributors
