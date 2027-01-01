# @angarika/postgres

## 3.35.0

### Minor Changes

- 454d689: PostgreSQL-адаптеры платформенных портов: `PostgresOutbox` (атомарный
  `UPDATE ... RETURNING` с lease/retry/dead-letter) и
  `PostgresIdempotencyStore` (`ON CONFLICT DO NOTHING`, replay/conflict).
  Контрактные тесты на PGlite.

### Patch Changes

- Updated dependencies [221747f]
  - @angarika/db@3.35.0
