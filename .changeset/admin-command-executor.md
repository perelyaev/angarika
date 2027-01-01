---
'@angarika/admin': patch
---

Исполнение команд вынесено в `AdminCommandExecutor`: origin/session,
capability, CSRF, разбор body, валидация схемы, аудит и ошибки больше не
живут в `Admin.handleCommand`. Публичный API не изменился.
