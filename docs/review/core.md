# Ревью: @angarika/core

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/core`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Runtime-нейтральное ядро: маршруты и IR, guards, валидация Standard Schema, middleware pipeline, Context, HttpError, Response/WS-контракты. Не импортирует node:*.

## 2. Публичный API

- `createApp`
- `App (get/post/put/patch/delete/on/use/ws/routes/handle/fetch)`
- `Context`
- `HttpError`
- `Middleware/Next`
- `RequestMetricsPort`
- `WS-контракты`

## 3. Зависимости и границы

- Runtime: нет runtime-зависимостей; только стандартные типы
- Package dependencies: нет
- Peer: нет

## 4. Что смотреть в коде

- Порядок middleware → guards → валидация → handler и short-circuit
- Слияние response headers из middleware с ответом handler (приоритет handler)
- IR: стабильность operationId, схем, errors
- Fast path при отсутствии middleware
- Ошибки: HttpError vs необработанное исключение, 204 при NOT_HANDLED

## 5. Риски и известные ограничения

- Публичный API 1.x: любые breaking-изменения Context/IR недопустимы
- Валидация ответа может менять тело/статус
- Fast mode и обычный Request должны давать одинаковую семантику

## 6. Файлы в ревью

Исходники (33):

- `src/app.test.ts`
- `src/app.ts`
- `src/auth.test.ts`
- `src/auth.ts`
- `src/context.test.ts`
- `src/context.ts`
- `src/encoding.test.ts`
- `src/encoding.ts`
- `src/errors.test.ts`
- `src/errors.ts`
- `src/http.ts`
- `src/index.ts`
- `src/ir-audit.test.ts`
- `src/logger.test.ts`
- `src/logger.ts`
- `src/mail.ts`
- `src/messages.test.ts`
- `src/messages.ts`
- `src/metrics.test.ts`
- `src/metrics.ts`
- `src/middleware.ts`
- `src/naming.ts`
- `src/ports.ts`
- `src/response-headers.test.ts`
- `src/response.ts`
- `src/router.ts`
- `src/schema.ts`
- `src/types.test.ts`
- `src/validation.test.ts`
- `src/version.test.ts`
- `src/ws-upgrade.test.ts`
- `src/ws.test.ts`
- `src/ws.ts`

Тесты (15):

- `src/app.test.ts`
- `src/auth.test.ts`
- `src/context.test.ts`
- `src/encoding.test.ts`
- `src/errors.test.ts`
- `src/ir-audit.test.ts`
- `src/logger.test.ts`
- `src/messages.test.ts`
- `src/metrics.test.ts`
- `src/response-headers.test.ts`
- `src/types.test.ts`
- `src/validation.test.ts`
- `src/version.test.ts`
- `src/ws-upgrade.test.ts`
- `src/ws.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/core build
pnpm --filter @angarika/core typecheck
pnpm --filter @angarika/core test
```

## 8. Чек-лист ревьюера

- [ ] Публичный API соответствует README и semver 1.x
- [ ] Нет `node:*` там, где пакет должен быть runtime-neutral
- [ ] Ошибки и границы (пустые входы, лимиты, таймауты) покрыты тестами
- [ ] Нет секретов/сырых путей в логах и метриках
- [ ] Документация и примеры не расходятся с кодом
- [ ] Нет скрытых breaking-изменений относительно 1.5.0

## 9. Вердикт

`pending` — заполняется ревьюером: approve / changes requested / block, с ссылками на строки.
