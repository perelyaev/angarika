---
'@angarika/sqlite': minor
---

SQLite-адаптеры платформенных портов: `SqliteOutbox` (at-least-once, lease,
retry, dead-letter) и `SqliteIdempotencyStore` (replay/conflict/in_progress)
поверх `node:sqlite`, с контрактными тестами.
