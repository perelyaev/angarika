# @angarika/db

## 3.36.0

### Minor Changes

- e1e51d2: Порт журнала аудита: `AuditStorePort`/`MemoryAuditStore`, SQLite/PostgreSQL
  адаптеры и общий `describeAuditContract` — cursor-пагинация, фильтры,
  выгрузка по окну и retention (maxRows/age).
- 54536e5: Порты User/Credential/Media: `UserStorePort`, `CredentialStorePort`,
  `MediaStorePort` с memory-адаптерами, SQLite/PostgreSQL-адаптерами и общими
  контрактами `describeUserContract`, `describeCredentialContract`,
  `describeMediaContract`.
- 9cd0c1c: Порт серверных сессий: `SessionStorePort`/`MemorySessionStore` в db,
  `SqliteSessionStore` и `PostgresSessionStore` в адаптерах, общий
  `describeSessionContract`. Контракт покрывает истёкшие сессии, список с
  текущей, revoke по actor и revokeOthers.
- ccc6e4a: Порт `UnitOfWorkPort` для композиции outbox/idempotency, memory-адаптер и
  SQLite/PostgreSQL-транзакционные обёртки (`BEGIN/COMMIT/ROLLBACK`).
- 54536e5: Порт пользователей Admin: `UserStorePort`/`MemoryUserStore`, SQLite и
  PostgreSQL-адаптеры, общий `describeUserContract` — CRUD, роли, disabled,
  пароль и TOTP-состояние, ownerCount.

## 3.35.0

### Minor Changes

- 221747f: Платформенные контракты для PR5: `OutboxStorePort`/`MemoryOutbox` и
  `IdempotencyStorePort`/`MemoryIdempotencyStore` с контрактными тестами.
  Очередь outbox — at-least-once с lease, retry и dead-letter; идемпотентность
  различает replay, конфликт hash и незавершённую запись.
