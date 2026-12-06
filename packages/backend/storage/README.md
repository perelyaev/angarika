# @angarika/backend-storage

`StoragePort` and an in-memory key-value store for Angarika. The port is an
async `get/set/delete/has/keys/clear` with TTL; memory is the first
implementation, with no external dependencies.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-storage
```

## Example

```ts
import { createMemoryStorage } from '@angarika/backend-storage';

const storage = createMemoryStorage();

await storage.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
const session = await storage.get<{ userId: number }>('session:42');

await storage.keys('session:');
await storage.delete('session:42');
```

## What matters

- keys are strings; `keys(prefix)` returns them sorted;
- `ttlMs` is a positive number; an expired entry disappears on read;
- values are stored as-is: this is process memory, not serialization;
- data is lost on restart — persistence needs another adapter of the same
  `StoragePort`.

Docs: https://angarika.ru · `docs/storage.md`

MIT © Angarika contributors
