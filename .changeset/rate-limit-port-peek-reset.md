---
'@angarika/core': minor
'@angarika/redis': minor
'@angarika/admin': minor
---

`RateLimitPort` получил `peek` (состояние ключа без учёта попытки) и `reset`
(сброс окна); в `MemoryRateLimit` добавлен `protectBlocked`, который не
вытесняет заблокированные ключи и отвечает fail-closed, когда все ключи
заблокированы. `createAdmin({ rateLimiter })` принимает любой порт: admin
больше не держит собственный Map счётчиков, а использует платформенный
лимитер (memory по умолчанию, Redis для нескольких инстансов).
