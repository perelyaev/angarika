---
'@angarika/postgres': minor
---

PostgreSQL-адаптеры платформенных портов: `PostgresOutbox` (атомарный
`UPDATE ... RETURNING` с lease/retry/dead-letter) и
`PostgresIdempotencyStore` (`ON CONFLICT DO NOTHING`, replay/conflict).
Контрактные тесты на PGlite.
