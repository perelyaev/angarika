---
'@angarika/db': minor
'@angarika/sqlite': minor
'@angarika/postgres': minor
'@angarika/testing': minor
---

Порт серверных сессий: `SessionStorePort`/`MemorySessionStore` в db,
`SqliteSessionStore` и `PostgresSessionStore` в адаптерах, общий
`describeSessionContract`. Контракт покрывает истёкшие сессии, список с
текущей, revoke по actor и revokeOthers.
