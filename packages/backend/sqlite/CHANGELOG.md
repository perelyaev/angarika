# @angarika/sqlite

## 3.35.0

### Minor Changes

- 5a82034: SQLite-адаптеры платформенных портов: `SqliteOutbox` (at-least-once, lease,
  retry, dead-letter) и `SqliteIdempotencyStore` (replay/conflict/in_progress)
  поверх `node:sqlite`, с контрактными тестами.

### Patch Changes

- Updated dependencies [221747f]
  - @angarika/db@3.35.0
