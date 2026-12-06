# MCP-инструменты из IR

## Что входит в v0.1

- **`generateTools(routes, { toJsonSchema, mutations })`** — чистая функция над
  IR: имя (`operationIdOf`), описание, `inputSchema`, `requiresAuth`.
- **`createMcpServer(app, options)`** — JSON-RPC 2.0: `initialize`,
  `tools/list`, `tools/call`. Notification (без `id`) ответа не получает.
- **`serveStdio(server)`** — построчный JSON-RPC поверх stdin/stdout.
- **`tools/call` идёт через `app.handle()`**: middleware, guards, валидация,
  словарь и формат ошибок — те же, что у HTTP. Отдельной «безопасности MCP» нет.

## Решения (зафиксированы)

- **`mutations: false` по умолчанию**: наружу только `GET`/`HEAD`; write-роуты
  включаются осознанно (`mutations: true`).
- **`readOnlyHint`**: в `tools/list` каждый read-only инструмент помечается
  `annotations: { readOnlyHint: true }`, write-инструменты — `false`: агент
  видит, что именно меняет состояние, до вызова.
- **Path-параметры** подставляются с `encodeURIComponent` — как у настоящего
  fetch-клиента. Отсутствие обязательного параметра — `-32602` до построения
  `Request`.
- **`Content-Type: application/json`** на POST/PUT/PATCH: без него парсер тела
  не распознает JSON и роут ответит 400 на валидных аргументах.
- **Аргументы вне path**: `GET`/`HEAD`/`DELETE` → query (массивы — повторные
  параметры, семантика `?a=1&a=2` зафиксирована в api.md), `POST`/`PUT`/`PATCH`
  → тело целиком. Фильтра по `inputSchema` нет: валидация роута — единственный
  источник правды, агент получает то же поведение, что curl-клиент.
- **Auth**: `authToken` из конфига MCP → `Authorization: Bearer`; 401/403 и
  тексты приходят из пайплайна.
- **Версия протокола**: объявляем одну; на чужую клиентскую отвечаем своей
  (сервер решает).
- **Бинарный ответ** — base64 с текстовым пояснением, без молчаливой
  UTF-8-порчи.
- **Таймаут** — на стороне клиента MCP; `tools/call` не оборачивается в
  `AbortController` до появления storage.
- **`maxResponseBytes`** (по умолчанию 64 КиБ): превышение — JSON-RPC ошибка
  `-32001` с фактическим размером и лимитом, не усечение. Усечённый JSON
  клиент принял бы за полный; сервер отклоняет до отправки. 64 КиБ — дефолт
  «под типичный JSON инструмента», не догма: поднимайте опцией под свои
  payloads.
- **Коллизия operationId** — `TypeError` при сборке инструментов (и на
  регистрации роута в ядре): два пути с одним `get_users_id` неразличимы в
  `tools/list` и клиенте. Сообщение содержит оба пути.

## Не делаем (скоуп-гейт)

`resources`/`prompts`/`sampling`, streaming-ответы, собственный auth MCP,
авто-генерацию UI, пагинацию `tools/list` (`cursor`): на 15–30 роутах весь
список отдаётся сразу.
