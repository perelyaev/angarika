# @angarika/postgres

## 3.37.0

### Minor Changes

- a321978: `PostgresAdminStorage` — готовое `AdminStoragePort` для `AdminOptions.storage`:
  пользователи, сессии, аудит, MFA-челленджи и резервные коды в PostgreSQL.
  Вместе с `createPostgresUnitOfWork` даёт полноценный PostgreSQL-профиль
  админки (проверено на PGlite: вход, сессия, команды, аудит).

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

### Patch Changes

- Updated dependencies [e1e51d2]
- Updated dependencies [54536e5]
- Updated dependencies [9cd0c1c]
- Updated dependencies [ccc6e4a]
- Updated dependencies [54536e5]
  - @angarika/db@3.36.0

## 3.35.0

### Minor Changes

- 454d689: PostgreSQL-адаптеры платформенных портов: `PostgresOutbox` (атомарный
  `UPDATE ... RETURNING` с lease/retry/dead-letter) и
  `PostgresIdempotencyStore` (`ON CONFLICT DO NOTHING`, replay/conflict).
  Контрактные тесты на PGlite.

### Patch Changes

- Updated dependencies [221747f]
  - @angarika/db@3.35.0
