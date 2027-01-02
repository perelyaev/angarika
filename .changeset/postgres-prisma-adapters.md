---
'@angarika/postgres': minor
---

Prisma-адаптеры: `PrismaOutbox`, `PrismaIdempotencyStore`, `PrismaUnitOfWork`
и фабрики `prismaOutboxInTransaction` / `prismaIdempotencyInTransaction`.

Адаптеры работают через raw SQL (`$queryRawUnsafe`/`$executeRawUnsafe`), поэтому
не требуют моделей приложения и `prisma generate` — достаточно клиента. Схема
таблиц совпадает с PostgreSQL-адаптерами. Поддерживаются Prisma 7 и 8: адаптер
принимает структурный `PrismaClientLike`, а не конкретную версию клиента.

`PrismaUnitOfWork.run` отдаёт `{ tx, outbox, idempotency }`: `tx` нужен, чтобы
записи приложения шли в той же транзакции, что и outbox. Без него откат
команды оставлял бы «висящее» сообщение — ровно та ошибка, от которой
UnitOfWork защищает.

Проверяется двумя уровнями: общие контракты outbox/idempotency на PGlite и
сценарий `pnpm test:prisma` на настоящем PostgreSQL (в CI — отдельный job с
сервисом `postgres:16-alpine`), где проверяются commit, rollback и
идемпотентность внутри транзакции.
