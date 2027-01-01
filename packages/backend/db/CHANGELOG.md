# @angarika/db

## 3.35.0

### Minor Changes

- 221747f: Платформенные контракты для PR5: `OutboxStorePort`/`MemoryOutbox` и
  `IdempotencyStorePort`/`MemoryIdempotencyStore` с контрактными тестами.
  Очередь outbox — at-least-once с lease, retry и dead-letter; идемпотентность
  различает replay, конфликт hash и незавершённую запись.
