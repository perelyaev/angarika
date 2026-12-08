# SQLite StoragePort

```ts
import { createSqliteStorage } from '@angarika/storage-sqlite';

const storage = createSqliteStorage({ path: './data/app.sqlite' });
await storage.set('session:1', { userId: 7 }, { ttlMs: 60_000 });
```

Один файл, без внешней инфраструктуры. Node ≥24 — используется встроенный
`node:sqlite`, без `better-sqlite3` и рантайм-зависимостей.

## Семантика

- **TTL как в memory**: `get`, `has`, `keys` не видят просроченную запись;
  `sweep()` и `sweepEvery` (по умолчанию 100 `set`) удаляют протухшие ключи,
  к которым не обращались.
- **`keys(prefix)` — диапазон** `key >= prefix AND key < prefix + '\uffff'`
  с `ORDER BY key`, не `LIKE`: `%` и `_` в префиксе остаются символами, а не
  шаблонами.
- **WAL + busy_timeout** включены сразу: два процесса на одном файле не
  ломают друг друга.
- **JSON round-trip**: `set` сериализует значение, `get` возвращает новый
  объект. Следствия:
  - `Date` становится ISO-строкой;
  - `Map`/`Set`/экземпляры классов теряют прототип (у `Map`/`Set` полей нет —
    останется `{}`);
  - `undefined`-поля исчезают;
  - мутации полученного объекта не видны в БД, пока не сделаете `set`.
    Это контракт адаптера, а не баг; для живых объектов нужен memory-адаптер.
- **Значения — JSON-совместимые**. `undefined`/функция/цикл дадут `TypeError`.

## Синхронный драйвер и граница

`node:sqlite` синхронный: `set/get` блокируют event loop. Для значений до
десятков КБ это незаметно; большие значения (мегабайты) нужно писать чанками
или на стороне вызывающего. В этом релизе граница зафиксирована, отдельной
оптимизации нет.

## API

```ts
new SqliteStorage({ path?, sweepEvery?, busyTimeoutMs? })
storage.sweep(): number   // удалено сейчас
storage.size: number      // строк в таблице, включая протухшие
storage.close(): void
```

Для тестов `:memory:`; для персистентности — путь к файлу во временном
каталоге. `close()` обязателен перед удалением файла.

## Драйвер миграций

`@angarika/storage-sqlite` содержит SQLite-реализацию порта
`MigrationStore` из `@angarika/migrations`:

```ts
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
// store.setup(), store.applied(), store.transaction(...)
store.close();
```

- Таблица `_angarika_migrations` (`id`, `checksum`, `applied_at`,
  `execution_ms`) создаётся идемпотентно.
- Одна транзакция на миграцию: `BEGIN IMMEDIATE` → SQL → запись → `COMMIT`;
  ошибка откатывает и DDL, и запись.
- `readOnly: true` не создаёт файл: `status` и `--dry-run` видят пустую
  историю вместо пустой БД, а `transaction()` отказывает.
- Драйвер синхронный (`node:sqlite`), порт асинхронный; контракт и
  ограничения — в [`migrations.md`](migrations.md).
