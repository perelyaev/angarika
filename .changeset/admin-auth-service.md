---
'@angarika/admin': patch
---

Вход, второй фактор и выход вынесены в `AdminAuthService`: логин, MFA-челлендж,
rate-limit политика и logout больше не живут в `Admin`. Публичный API не
изменился.
