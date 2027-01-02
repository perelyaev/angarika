# @angarika/postgres

PostgreSQL-адаптеры Angarika: `StoragePort`, `MigrationStore` и очередь
`AtLeastOnceQueuePort`/`DeadLetterQueuePort`. Пакет не зависит от `pg`:
принимает любой пул со структурным `query(text, values)` — `pg.Pool`,
`PGlite`, обёртка над существующим клиентом.

`````ts
import pg from 'pg';
import { createPostgresStorage } from '@angarika/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const storage = await createPostgresStorage(pool);

await storage.set('session:1', { userId: 'u1' }, { ttlMs: 60_000 });
await storage.get('session:1'); // { userId: 'u1' }
```

Журнал миграций:

````ts
import { MigrationRunner } from '@angarika/db';
import { createPostgresMigrationStore } from '@angarika/postgres';

const store = createPostgresMigrationStore(pool);
await store.setup();

const runner = new MigrationRunner({ store, migrations });
await runner.migrate();
```

Транзакция идёт на отдельном соединении, если пул умеет `connect()`
(`pg.Pool`); для PGlite используется единственная сессия. DDL и запись в
`_angarika_migrations` коммитятся или откатываются вместе.

Очередь:

````ts
import { createPostgresQueue } from '@angarika/postgres';

const queue = createPostgresQueue(pool, { visibilityTimeoutMs: 30_000 });
await queue.enqueue('mail.send', { to: 'user@example.com' });

const consumer = await queue.openConsumer(async (task) => {
  await sendMail(task.payload);
});

await consumer.stop();
await queue.close();
```

Захват — `FOR UPDATE SKIP LOCKED`, поэтому несколько процессов не берут одну
задачу. Гарантия at-least-once: после падения handler-а задача вернётся с
`attempts + 1`, после `maxAttempts` уйдёт в DLQ (`stats`, `dlqList`,
`dlqRequeue`).

## Prisma

Адаптеры поверх Prisma Client: `PrismaOutbox`, `PrismaIdempotencyStore` и
`PrismaUnitOfWork`. Работают через raw SQL (`$queryRawUnsafe` /
`$executeRawUnsafe`), поэтому **пользовательские модели и `prisma generate`
для адаптера не нужны** — достаточно клиента. Схема таблиц совпадает с
PostgreSQL-адаптерами, оба набора могут работать с одной базой.

Поддерживаются Prisma 7 и 8: адаптер принимает структурный
`PrismaClientLike` (`$transaction`), а не конкретную версию клиента.

````ts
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

// Таблицы создаются один раз при старте.
const outbox = await createPrismaOutbox(prisma);
const idempotency = await createPrismaIdempotencyStore(prisma);

const unitOfWork = createPrismaUnitOfWork({
  prisma,
  outbox: prismaOutboxInTransaction(),
  idempotency: prismaIdempotencyInTransaction(),
});

await unitOfWork.run(async ({ tx, outbox, idempotency }) => {
  await idempotency.begin({ scope: 'order', key, requestHash, expiresAt });
  await tx.order.create({ data: { id, ... } }); // своя модель — в той же транзакции
  await outbox.enqueue({ topic: 'order.created', payload: { id } });
});
```

`tx` в контексте обязателен: без него пользовательские записи уходили бы вне
`$transaction`, и откат команды оставлял бы их в базе. Outbox и idempotency
внутри `run` пишут в ту же транзакцию, поэтому «команда + сообщение»
фиксируются или откатываются вместе.

`createPrismaOutbox`/`createPrismaIdempotencyStore` (вне транзакции) нужны для
воркера: он забирает сообщения отдельными короткими транзакциями.

Интеграционный сценарий на настоящем PostgreSQL — `pnpm test:prisma` в пакете
(нужен `DATABASE_URL` и `pnpm prisma:generate`); в CI он идёт отдельным job
с сервисом `postgres`.

## UnitOfWork

```ts
import pg from 'pg';
import { createPostgresUnitOfWork } from '@angarika/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const unitOfWork = createPostgresUnitOfWork({ pool });

await unitOfWork.run(async ({ outbox, idempotency }) => {
  await idempotency.begin({ scope: 'order', key, requestHash, expiresAt });
  await outbox.enqueue({ topic: 'order.created', payload: { id } });
});
```

На `pg.Pool` транзакция берёт выделенное соединение и отпускает его в конце:
иначе `BEGIN`/`COMMIT` уходят на разные соединения и откат не убирает
outbox-сообщение. Outbox и idempotency внутри `run` создаются на соединении
транзакции автоматически.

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

- пул принадлежит приложению: пакет не закрывает его. Транзакциями управляют
  `PostgresMigrationStore.transaction()` и `PostgresUnitOfWork.run()`; очередь
  и журнал миграций используют соединения пула.
- `pool.query(...)` внутри `run` берёт **другое** соединение и в транзакцию не
  попадает. Прикладные записи в транзакции — через Prisma-путь (`tx` в
  контексте) или до/после `run`.

`````
