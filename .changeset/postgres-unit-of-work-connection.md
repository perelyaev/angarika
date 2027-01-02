---
'@angarika/postgres': minor
---

`PostgresUnitOfWork` берёт выделенное соединение из пула и создаёт outbox с
idempotency на нём.

Раньше `BEGIN`/`COMMIT`/`ROLLBACK` шли через пул, а `PostgresOutbox` на каждый
запрос брал новое соединение. На `pg.Pool` это значит, что откат команды не
убирал outbox-сообщение: транзакция и запись оказывались на разных
соединениях. На PGlite (одна сессия) проблема не проявлялась, поэтому тесты её
не ловили.

- `PostgresUnitOfWorkOptions` принимает `{ outbox: { table }, idempotency: { table } }`
  вместо готовых экземпляров портов — порты создаются на соединении транзакции;
- добавлены `postgresOutboxOnClient` и `postgresIdempotencyOnClient` для
  явной привязки к соединению;
- `init()` создаёт таблицы; первый `run` дожидается схемы сам;
- вложенный `run` отклоняется, соединение возвращается в пул с ошибкой, если
  `ROLLBACK` не прошёл.

Проверяется на реальном PostgreSQL в `pnpm test:prisma`: commit, откат и
восстановление пула после отката.
