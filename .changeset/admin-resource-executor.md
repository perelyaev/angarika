---
'@angarika/admin': patch
---

`handleResourceList` вынесен в `AdminResourceExecutor`: origin/session,
read-capability, валидация query и запуск доменного `list.run` больше не
живут в `Admin`. Публичный API не изменился.
