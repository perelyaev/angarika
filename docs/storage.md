# Storage: key-value порт

`StoragePort` — асинхронное key-value хранилище в ядре. Реализации:
`@angarika/backend-storage` (`MemoryStorage`) — в процессе;
`@angarika/backend-storage-sqlite` — файл SQLite, данные переживают рестарт.
Оба проходят один контракт-сьют `describeStorageContract` из
`@angarika/backend-testing`.

## API

```ts
interface StoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: { ttlMs?: number }): Promise<void>;
  delete(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  keys(prefix?: string): Promise<readonly string[]>;
  clear(prefix?: string): Promise<void>;
}
```

```ts
import { createMemoryStorage } from '@angarika/backend-storage';

const storage = createMemoryStorage();

await storage.set('session:42', { userId: 42 }, { ttlMs: 60_000 });
const session = await storage.get<{ userId: number }>('session:42');

await storage.keys('session:'); // отсортированы
await storage.clear('session:');
```

`get<T>` — договорённость вызывающего, а не проверка хранилища: если под
ключом лежит значение другого типа, порт вернёт его как есть. Memory-адаптер
не сериализует и не валидирует; Redis-адаптер будет вести себя так же.

## Решения

- **Async по контракту**: удалённый адаптер (Redis, БД) не должен менять форму
  вызовов; память просто возвращает уже готовые промисы.
- **TTL на уровне порта**: у сессий и кэшей одинаковый жизненный цикл, но
  разные адаптеры. `ttlMs` — положительное число, иначе `RangeError`.
  `get`, `has` и `keys` видят только живые записи: просроченные удаляются
  лениво при чтении, а не возвращаются как «пустые».
- **Sweep при `set`**: memory-адаптер раз в N записей (`sweepEvery`, по
  умолчанию 100) удаляет протухшие ключи, к которым не обращались. Иначе
  TTL-записи без чтений жили бы до перезапуска. `sweep()` — seam для тестов.
- **`keys(prefix)`**: для history/replay и админских выборок нужен список, а
  не только точечный `get`. Сортировка — часть контракта, чтобы ответы были
  детерминированными. История hub читается как `keys(prefix)` + N `get` —
  O(N) по числу записей; Redis-адаптер сможет оптимизировать это без смены
  API.
- **Значения не сериализуются в памяти**: это осознанно; удалённый адаптер
  сериализует сам. Для памяти действует правило «JSON-совместимые значения»,
  чтобы переход на Redis не менял семантику.
- **Память — не кэш и не БД**: данные теряются при перезапуске. Для
  персистентности — другой адаптер, без изменения объявлений в приложении.

## Не делаем (скоуп-гейт)

Транзакции, watchers, индексы, TTL на уровне ключа в Redis-специфике —
появятся вместе с реальным адаптером и его требованиями.
