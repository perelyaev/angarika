---
'@angarika/postgres': minor
---

`PostgresAdminStorage` — готовое `AdminStoragePort` для `AdminOptions.storage`:
пользователи, сессии, аудит, MFA-челленджи и резервные коды в PostgreSQL.
Вместе с `createPostgresUnitOfWork` даёт полноценный PostgreSQL-профиль
админки (проверено на PGlite: вход, сессия, команды, аудит).
