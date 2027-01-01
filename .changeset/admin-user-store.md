---
'@angarika/admin': patch
---

Доступ к пользователям и RBAC вынесен в `AdminUserStore`: SQL и маппинг
строк больше не живут в `Admin`. Публичный API и поведение не изменились.
