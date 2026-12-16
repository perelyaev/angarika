# Code review packets

По одному файлу на пакет. В каждом: назначение, публичный API, зависимости,
фокус ревью, риски, файлы, команды и чек-лист.

| Пакет                                               | Каталог                                  | Что ревьюим                                  |
| --------------------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| [@angarika/core](./core.md)                         | `packages/backend/core`                  | Ядро: роутер, IR, контекст, middleware       |
| [@angarika/node](./node.md)                         | `packages/backend/node`                  | Node HTTP-транспорт                          |
| [@angarika/websocket](./websocket.md)               | `packages/backend/node-ws`               | Node WebSocket-транспорт                     |
| [@angarika/auth](./auth.md)                         | `packages/backend/auth`                  | JWT-аутентификация и guards                  |
| [@angarika/openapi](./openapi.md)                   | `packages/backend/openapi`               | Генератор OpenAPI 3.1                        |
| [@angarika/mcp](./mcp.md)                           | `packages/backend/mcp`                   | MCP tools из IR                              |
| [@angarika/hub](./hub.md)                           | `packages/backend/hub`                   | Realtime hub: комнаты, broadcast, history    |
| [@angarika/file-server](./file-server.md)           | `packages/backend/static`                | HTTP-отдача файлов                           |
| [@angarika/client-generator](./client-generator.md) | `packages/backend/client`                | Генератор типизированного клиента            |
| [@angarika/testing](./testing.md)                   | `packages/backend/testing`               | Тестовые утилиты и контракт-сьюты            |
| [@angarika/mail](./mail.md)                         | `packages/backend/mail`                  | Почтовый порт и SMTP                         |
| [@angarika/storage](./storage.md)                   | `packages/backend/storage`               | StoragePort и memory-адаптер                 |
| [@angarika/storage-sqlite](./storage-sqlite.md)     | `packages/backend/storage-sqlite`        | SQLite storage + migration driver            |
| [@angarika/migrations](./migrations.md)             | `packages/backend/migrations`            | SQL-миграции и seeds                         |
| [@angarika/rate-limit](./rate-limit.md)             | `packages/backend/rate-limit`            | RateLimitPort и memory fixed-window          |
| [@angarika/queue](./queue.md)                       | `packages/backend/queue`                 | QueuePort и in-memory очередь                |
| [@angarika/queue-sqlite](./queue-sqlite.md)         | `packages/backend/queue-sqlite`          | Durable SQLite-очередь: claim/visibility/DLQ |
| [@angarika/metrics](./metrics.md)                   | `packages/backend/metrics`               | Prometheus-метрики                           |
| [@angarika/cors](./cors.md)                         | `packages/backend/cors`                  | CORS-политика                                |
| [@angarika/react](./react.md)                       | `packages/frontend/react`                | React-адаптеры: query/mutation/subscription  |
| [@angarika/vue](./vue.md)                           | `packages/frontend/vue`                  | Vue-адаптеры: query/mutation/subscription    |
| [@angarika/cli](./cli.md)                           | `packages/tools/cli`                     | CLI: Artisan-style команды                   |
| [create-angarika](./create-angarika.md)             | `packages/tools/create-angarika-backend` | Скаффолдер проекта                           |

## Порядок ревью

1. `core` — от него зависят все.
2. `node`, `websocket`, `file-server`, `cors` — транспорт и HTTP-политики.
3. `storage`, `storage-sqlite`, `migrations` — данные.
4. `auth`, `mail`, `rate-limit`, `queue`, `queue-sqlite`, `hub`, `metrics` —
   сервисы.
5. `openapi`, `mcp`, `client-generator`, `testing` — артефакты и тесты.
6. `react`, `vue`, `cli`, `create-angarika` — DX.

Правило: пакет получает `approve` только после зелёных build/typecheck/test
и закрытого чек-листа; замечания фиксируются в разделе «Вердикт».

## Бенчмарки

- [search-normalization](./bench/search-normalization.md) — NFKC: целостная
  нормализация против побуквенной, декомпозированная `й`.
