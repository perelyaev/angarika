---
'@angarika/admin': minor
---

Команды поддерживают `Idempotency-Key` и outbox: `AdminOptions.idempotency`
и `outbox` принимают структурные порты, совместимые с `@angarika/db`. Повтор ключа с тем
же body отдаёт сохранённый ответ, другой body — 409; успешные команды пишут
событие `admin.command` в outbox (best-effort).
