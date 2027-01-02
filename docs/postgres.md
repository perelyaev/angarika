# PostgreSQL: StoragePort, MigrationStore и очередь

`@angarika/postgres` — адаптеры `StoragePort`, `MigrationStore` и очереди
`AtLeastOnceQueuePort`/`DeadLetterQueuePort` поверх PostgreSQL. Пакет не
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
- Пул принадлежит приложению: пакет не закрывает его. Транзакцией управляет
  только `PostgresMigrationStore.transaction()`; очередь и журнал миграций
  используют соединения пула.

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

## Очередь

```ts
import { createPostgresQueue } from '@angarika/postgres';

const queue = createPostgresQueue(pool, { visibilityTimeoutMs: 30_000 });
await queue.enqueue('mail.send', { to: 'user@example.com' });

const consumer = await queue.openConsumer(async (task) => {
  await sendMail(task.payload);
});

await consumer.stop();
await queue.close();
```

Захват — `FOR UPDATE SKIP LOCKED`: несколько процессов/потребителей не берут
одну задачу. Профиль at-least-once: падение handler-а возвращает задачу с
`attempts + 1` и backoff, после `maxAttempts` — DLQ. Доступны `stats()`,
`dlqList({ limit, cursor })`, `dlqRequeue(id)`; `dlqRequeue` клонирует запись,
оригинал остаётся в журнале.

Опции: `queue`, `visibilityTimeoutMs`, `maxAttempts`, `pollIntervalMs`,
`batchSize`, `drainTimeoutMs`, `failedTtlMs`, `now` (для тестов).

## Prisma

Тот же пакет даёт адаптеры поверх Prisma Client: `PrismaOutbox`,
`PrismaIdempotencyStore`, `PrismaUnitOfWork`. Они работают через raw SQL, а
значит **не требуют ваших моделей и `prisma generate`** — достаточно клиента.
Схема таблиц совпадает с PostgreSQL-адаптерами, поэтому оба набора можно
держать на одной базе.

Поддерживаются Prisma 7 и 8: адаптер принимает структурный `PrismaClientLike`
(`$transaction`), а не конкретную версию сгенерированного клиента.

```ts
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';
import {
  createPrismaIdempotencyStore,
  createPrismaOutbox,
  createPrismaUnitOfWork,
  prismaIdempotencyInTransaction,
  prismaOutboxInTransaction,
} from '@angarika/postgres';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

await createPrismaOutbox(prisma); // создаёт таблицу один раз
await createPrismaIdempotencyStore(prisma);

const unitOfWork = createPrismaUnitOfWork({
  prisma,
  outbox: prismaOutboxInTransaction(),
  idempotency: prismaIdempotencyInTransaction(),
});

await unitOfWork.run(async ({ tx, outbox, idempotency }) => {
  await idempotency.begin({ scope: 'order', key, requestHash, expiresAt });
  await tx.order.create({ data: { id } }); // своя модель — в той же транзакции
  await outbox.enqueue({ topic: 'order.created', payload: { id } });
});
```

`tx` в контексте обязателен: без него записи приложения уходили бы вне
`$transaction`, и откат команды оставлял бы их в базе. Outbox и idempotency
внутри `run` пишут в ту же транзакцию — «команда + сообщение» фиксируются или
откатываются вместе.

Воркер использует `createPrismaOutbox`/`createPrismaIdempotencyStore` вне
транзакции: он забирает сообщения отдельными короткими транзакциями.

## UnitOfWork

`PostgresUnitOfWork` даёт транзакционную границу «команда + outbox +
idempotency» без ORM:

```ts
import pg from 'pg';
import { createPostgresUnitOfWork } from '@angarika/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const unitOfWork = createPostgresUnitOfWork({ pool });

await unitOfWork.run(async ({ outbox, idempotency }) => {
  await idempotency.begin({ scope: 'order', key, requestHash, expiresAt });
  await pool.query('INSERT INTO orders (id) VALUES ($1)', [id]); // в той же транзакции?
  await outbox.enqueue({ topic: 'order.created', payload: { id } });
});
```

Две вещи, которые легко сделать неправильно:

1. **Соединение.** Если пул умеет `connect()` (`pg.Pool`), транзакция берёт
   выделенное соединение и отпускает его в конце. Без этого `BEGIN`/`COMMIT`
   уходят на разные соединения пула, и откат не убирает outbox-сообщение.
   PGlite — одна сессия, `connect` не нужен.
2. **Свои запросы.** `pool.query(...)` внутри `run` берёт **другое**
   соединение и в транзакцию не попадает. Для собственных команд нужен
   клиент транзакции — сейчас он доступен только через
   `postgresOutboxOnClient`/`postgresIdempotencyOnClient`, то есть для
   прикладных запросов используйте Prisma-путь (`tx` в контексте) или
   выполняйте их до/после `run`.

Outbox и idempotency внутри `run` создаются на соединении транзакции
автоматически; опции `{ outbox: { table }, idempotency: { table } }` задают
имена таблиц. Схема создаётся лениво при первом `run` (или явным `init()`).

## Тесты

Контракты `describeStorageContract`, `describeMigrationStoreContract`,
`describeQueuePortContract`, `describeAtLeastOnceQueueContract` и
`describeDeadLetterQueueContract` из `@angarika/testing` прогоняются на PGlite
(WASM PostgreSQL) в тестах пакета — внешний сервер для тестов не нужен.

Prisma-адаптер так проверить нельзя: PGlite не даёт интерактивных транзакций
Prisma, а именно откат и есть предмет проверки. Для него есть отдельный
сценарий на настоящем PostgreSQL:

```bash
cd packages/backend/postgres
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/angarika_test \
  pnpm prisma:generate && pnpm test:prisma
```

В CI это отдельный job `prisma` с сервисом `postgres:16-alpine`.
