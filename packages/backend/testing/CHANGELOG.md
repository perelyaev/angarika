# @angarika/testing

## 3.38.0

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
- 54536e5: Порт пользователей Admin: `UserStorePort`/`MemoryUserStore`, SQLite и
  PostgreSQL-адаптеры, общий `describeUserContract` — CRUD, роли, disabled,
  пароль и TOTP-состояние, ownerCount.

## 3.37.0

### Minor Changes

- e3a84a1: Общие контрактные сьюты `describeOutboxContract` и
  `describeIdempotencyContract` для memory/SQLite/PostgreSQL-адаптеров.

## 3.36.0

### Minor Changes

- 808fe18: `RateLimitPort` получил `peek` (состояние ключа без учёта попытки) и `reset`
  (сброс окна); в `MemoryRateLimit` добавлен `protectBlocked`: при переполнении
  он вытесняет только истёкшие окна, активные счётчики не сбрасываются флудом
  ключей, а новые ключи получают fail-closed отказ. `peek` и `consume`
  согласованы при смене `limit` на том же ключе.

  `createAdmin({ rateLimiter })` принимает любой порт: admin больше не держит
  собственный Map счётчиков, а использует платформенный лимитер (memory по
  умолчанию, Redis для нескольких инстансов). Попытка входа резервируется через
  `consume` **до** scrypt, поэтому параллельный залп не превышает лимит;
  `Retry-After` ограничен окном политики, даже если часы порта (Redis `TIME`)
  расходятся с локальными.

  Контрактный сьют `describeRateLimitContract` теперь требует `peek`/`reset` и
  проверяет, что `peek` не расходует лимит, не создаёт ключ и не продлевает TTL.

## 3.35.0

### Minor Changes

- 5a86dd8: `RateLimitPort` получил `peek` (состояние ключа без учёта попытки) и `reset`
  (сброс окна); в `MemoryRateLimit` добавлен `protectBlocked`: при переполнении
  он вытесняет только истёкшие окна, активные счётчики не сбрасываются флудом
  ключей, а новые ключи получают fail-closed отказ. `peek` и `consume`
  согласованы при смене `limit` на том же ключе.

  `createAdmin({ rateLimiter })` принимает любой порт: admin больше не держит
  собственный Map счётчиков, а использует платформенный лимитер (memory по
  умолчанию, Redis для нескольких инстансов). Попытка входа резервируется через
  `consume` **до** scrypt, поэтому параллельный залп не превышает лимит;
  `Retry-After` ограничен окном политики, даже если часы порта (Redis `TIME`)
  расходятся с локальными.

  Контрактный сьют `describeRateLimitContract` теперь требует `peek`/`reset` и
  проверяет, что `peek` не расходует лимит, не создаёт ключ и не продлевает TTL.
