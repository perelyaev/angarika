# Переход с 2.x на 3.0

3.0 — очистка публичного API: удалены алиасы, обещанные к удалению, и
legacy-флаг. Новых обязательных настроек и портов нет; приложение,
написанное по документации 2.x, продолжает работать после замены имён.

## Что удалено

| Было (2.x)                                  | Стало (3.0)                                         |
| ------------------------------------------- | --------------------------------------------------- |
| `jwtAuth`                                   | `createJwtAuth`                                     |
| `listen`                                    | `serve`                                             |
| `upgradeWebSockets`                         | `websocket`                                         |
| `computeBackoff`, `classifyResponse`        | внутренние helper'ы; используйте `openOfflineQueue` |
| `filterHeaders`, `parseRetryAfter`          | внутренние helper'ы; `requestIdFactory`             |
| `generateRequestId`                         | `openOfflineQueue` / `requestIdFactory`             |
| `PWA_MODULE_TEMPLATE`, `PWA_CHECK_TEMPLATE` | `pwaFiles()`                                        |
| `PWA_OFFLINE_HTML`                          | `pwaFiles()`                                        |
| `serve(app, { fast: false })`               | `serve(app, { richRequest: true })`                 |

Удалённые имена не оставлены заглушками: `check:public-api` фиксирует
отсутствие, а не «тихий» алиас.

## Изменения поведения

- **405 вместо 404.** Известный путь с неподдерживаемым методом возвращает
  `405` и `Allow`; guards на 405 не выполняются. Неизвестный путь — `404`.
  Подробности: [ADR 0011](adr/0011-405-method-not-allowed.md).
- **Host больше не влияет на путь.** `request.url` в Node-адаптере строится
  от `http://localhost`; реальный хост доступен как `ctx.host` (или
  `null`). Код, который парсил `ctx.request.url` ради origin/Host, нужно
  перевести на `ctx.host`.
- **`fast` удалён.** Второй флаг убран; rich-режим включается только
  `richRequest: true`.

## Что нового

- `@angarika/ui` — React UI-кит (компоненты, `cn`, CSS-токены), MIT, без
  runtime-зависимостей. `angarika add ui` теперь берёт файлы из пакета.
- `serve()`: `keepAliveTimeout`, `headersTimeout`, `requestTimeout`.
- Гейты `check:generators`, `check:links`, `check:llms`, `format:check` в
  `verify`; CI на Windows и Node 24/26.

## Порядок обновления

1. Обновите все `@angarika/*` до `^3.0.0` одной группой (версии lockstep).
2. Замените удалённые имена по таблице; TypeScript покажет каждое место.
3. Если читали `ctx.request.url` ради хоста — перейдите на `ctx.host`.
4. Проверьте обработку 405: клиенты, которые полагались на 404 при неверном
   методе.
5. Для PWA: если использовали сырые шаблоны, перейдите на `pwaFiles()` или
   пакетный рецепт.

## Остаётся deprecated

`QueuePort.consume()` помечен `@deprecated` с 2.0; удаление планируется в
3.1. Новый код использует `openConsumer()`.
