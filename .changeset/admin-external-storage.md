---
'@angarika/admin': minor
---

`AdminOptions.storage` и `AdminOptions.transaction` принимают внешний набор
портов (`AdminStoragePort`: users/sessions/audit/mfa) и транзакционную
границу. С ними `Admin` работает без встроенного SQLite — так подключается
PostgreSQL-профиль через `@angarika/postgres`. Без `storage` поведение
прежнее: SQLite открывается из `databasePath`.
