# @angarika/backend-storage

`StoragePort` и in-memory key-value хранилище для Angarika. Порт — async
`get/set/delete/has/keys/clear` с TTL; память — первая реализация, без
внешних зависимостей.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-storage
```

## Пример

```ts
import { createMemoryStorage } from '@angarika/backend-storage';

const storage = createMemoryStorage();

await storage.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
const session = await storage.get<{ userId: number }>('session:42');

await storage.keys('session:');
await storage.delete('session:42');
```

## Что важно

- ключи — строки; `keys(prefix)` возвращает их отсортированными;
- `ttlMs` — положительное число; просроченная запись исчезает при чтении;
- значения хранятся как есть: это память процесса, не сериализация;
- при перезапуске данные теряются — для персистентности нужен другой адаптер
  того же `StoragePort`.

Полная документация: https://angarika.ru · `docs/storage.md`.

MIT © Angarika contributors
