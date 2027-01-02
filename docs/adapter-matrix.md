# Adapter capability matrix

Матрица «адаптер → гарантии → когда выбирать». Профили подтверждаются типами
и контрактными сьютами из `@angarika/testing`; запись в таблице без сьюта
не считается подтверждённой гарантией.

| Возможность | Реализация                       | Профиль / гарантии                                                                                                                                                          | Контрактный сьют                                                                                    | Когда выбирать                                                                                       |
| ----------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Queue       | `@angarika/db` memory            | базовый `QueuePort`; at-most-once, FIFO, без durable-доставки                                                                                                               | `describeQueuePortContract`                                                                         | тесты, примеры, короткоживущие задачи                                                                |
| Queue       | `@angarika/sqlite`               | `AtLeastOnceQueuePort` + `DeadLetterQueuePort`: visibility, attempts, retry/backoff, DLQ, `stats`/`dlqList`/`dlqRequeue`                                                    | `describeQueuePortContract`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`  | несколько процессов/рестарты, нужна durable-доставка; идемпотентность эффекта остаётся у потребителя |
| Queue       | `@angarika/postgres`             | `AtLeastOnceQueuePort` + `DeadLetterQueuePort`: `FOR UPDATE SKIP LOCKED`, visibility, attempts, retry/backoff, DLQ                                                          | `describeQueuePortContract`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`  | PostgreSQL-инсталляции с несколькими воркерами                                                       |
| Queue       | `@angarika/redis`                | `AtLeastOnceQueuePort` + `DeadLetterQueuePort`: Lua `EVAL`, ZSET ready/reserved/dead, visibility, retry/backoff, DLQ                                                        | `describeQueuePortContract`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`  | несколько воркеров на общем Redis; durability зависит от настроек Redis                              |
| Storage     | `@angarika/db` memory            | KV + TTL, без персистентности                                                                                                                                               | `describeStorageContract`                                                                           | кэш/сессии/тесты                                                                                     |
| Storage     | `@angarika/sqlite`               | KV + TTL в SQLite, персистентность между рестартами                                                                                                                         | `describeStorageContract`                                                                           | локальный single-node production                                                                     |
| Storage     | `@angarika/postgres`             | KV + TTL в PostgreSQL, `COLLATE "C"` для keys, `sweep()`; пул передаёт приложение                                                                                           | `describeStorageContract`                                                                           | несколько процессов/серверов на общем PostgreSQL                                                     |
| Storage     | `@angarika/redis`                | KV + TTL в Redis, JSON, `keys`/`clear` с сортировкой UTF-8; один Redis (не Cluster)                                                                                         | `describeStorageContract`                                                                           | общий Redis для нескольких процессов; ключи не шардируются                                           |
| Rate limit  | `@angarika/core` MemoryRateLimit | fixed window; `consume`/`peek`/`reset`; `protectBlocked` вытесняет только истёкшие окна, активные счётчики не сбрасываются (full → fail-closed); до 2× лимита на стыке окон | `describeRateLimitContract`                                                                         | один процесс / тесты                                                                                 |
| Rate limit  | `@angarika/redis`                | fixed window, atomic Lua `EVAL` over hash `{count, reset}`; `peek` без инкремента и `reset`; общий лимит для процессов                                                      | `describeRateLimitContract`                                                                         | несколько процессов/серверов с общим Redis                                                           |
| Mail        | `@angarika/mail` SMTP            | single relay, без MX/очереди; отправка через submission                                                                                                                     | `describeMailContract` (+ memory-эталон `MemoryMail`)                                               | почта через собственный Postfix/SMTP                                                                 |
| Migrations  | `@angarika/sqlite`               | checksum, строгий порядок, rollback, транзакция на миграцию; журнал `MigrationStore`                                                                                        | `describeMigrationStoreContract` (+ memory-эталон `MemoryMigrationStore`)                           | SQLite-приложения                                                                                    |
| Migrations  | `@angarika/postgres`             | checksum, строгий порядок, rollback, транзакция на миграцию; журнал `MigrationStore`                                                                                        | `describeMigrationStoreContract`                                                                    | PostgreSQL-приложения                                                                                |
| UnitOfWork  | `@angarika/db` memory            | композиция outbox + idempotency без реального rollback                                                                                                                      | `describeOutboxContract`, `describeIdempotencyContract` (memory-эталон)                             | тесты и прототипы                                                                                    |
| UnitOfWork  | `@angarika/postgres`             | `BEGIN`/`COMMIT`/`ROLLBACK` на выделенном соединении пула; outbox и idempotency пишут в ту же транзакцию                                                                    | `describeOutboxContract`, `describeIdempotencyContract` + `unit-of-work.test.ts`                    | PostgreSQL-приложения без ORM                                                                        |
| UnitOfWork  | `@angarika/postgres` (Prisma)    | интерактивная транзакция `$transaction`; контекст отдаёт `tx` для моделей приложения; Prisma 7 и 8                                                                          | `describeOutboxContract`, `describeIdempotencyContract` (PGlite) + `pnpm test:prisma` на PostgreSQL | приложения на Prisma, которым нужен атомарный «команда + outbox»                                     |
| Transport   | `@angarika/node`                 | Fetch-совместимый HTTP, статика с ETag/Range, graceful shutdown, health                                                                                                     | `describeHttpTransportContract` (`@angarika/node/testing`; `app.fetch` и `serve`)                   | Node single-node                                                                                     |
| Transport   | `@angarika/websocket`            | WebSocket поверх `ws`; WS route compatibility                                                                                                                               | `describeWebSocketTransportContract` (`@angarika/websocket/testing`; `MemoryTransport` и `ws`)      | realtime-комнаты/hub                                                                                 |

## Платформа

- `@angarika/db` требует **Node.js >= 24**: корень использует
  `node:fs`/`node:crypto`/`node:path` (discovery и checksum миграций), это не
  edge/browser-пакет. Его автономность — отсутствие зависимости от
  `@angarika/core`, а не переносимость за пределы Node.
- `@angarika/sqlite` требует **Node.js >= 24** и встроенного `node:sqlite`.
  Статус `node:sqlite` проверяется по документации той версии Node, на
  которой работает приложение. CI гоняет контрактный сьют на Node 24 и 26:
  версия SQLite и API `node:sqlite` привязаны к версии Node, поэтому обе
  линии должны оставаться зелёными.
- `@angarika/node`, `@angarika/websocket`, `@angarika/mail` и
  `@angarika/client` также Node-пакеты; `@angarika/core`, `@angarika/react`
  и `@angarika/pwa` не импортируют `node:*`.

## Правила замены

Граница доказанности: сьюты есть для storage, rate-limit, queue (базовый
профиль, at-least-once, DLQ), mail и журнала миграций (`@angarika/testing`),
HTTP-транспорта (`@angarika/node/testing`) и WebSocket
(`@angarika/websocket/testing`). Каждый сьют прогнан по двум реализациям:
memory + рабочий адаптер (SMTP/`app.fetch`/`serve`/`ws`).

- Адаптер зависит от своего контракта и фундамента, но не от другого адаптера.
- `QueuePort` не обещает exactly-once: at-least-once допускает повтор;
  идемпотентный эффект живёт в доменном хранилище потребителя.
- Порт добавляется, когда есть второй адаптер или внешний потребитель с
  отличающимся контрактом; спекулятивный порт не вводится.
- `StoragePort` — KV для кэша/сессий, не транзакционная БД для доменных
  счетов; для таких данных вводится собственный доменный порт.
- Смена адаптера не меняет ожидаемого поведения или сразу сообщает, каких
  гарантий не хватает (тип профиля + контрактный сьют + эта колонка).

См. [составную архитектуру](design/composable-architecture.md).
