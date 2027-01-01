---
'@angarika/admin': minor
'@angarika/sqlite': minor
---

SQLite-хранилище Admin переехало в `@angarika/sqlite` (`SqliteAdminStorage`,
`createSqliteAdminStorage`, `openAdminDatabase`, `ADMIN_SCHEMA_VERSION`).
`@angarika/admin` больше не импортирует `node:sqlite` и не держит собственную
схему: без `options.storage` он берёт `@angarika/sqlite` (необязательный peer)
или `options.sqliteStorage`. Поведение по умолчанию не изменилось.
