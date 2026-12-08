# Ревью: @angarika/client-generator

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/client`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Генерация client/types/errors/ws из IR; AbortSignal в RequestOptions; детерминированные файлы.

## 2. Публичный API

- `generateClient`
- `writeClient`
- `ClientOptions`
- `RequestOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core (типы)
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- AbortSignal во всех методах и перекрытие client/call signal
- Детерминизм и порядок файлов
- Типы body/query/headers/errors
- WS-клиент и reconnect-контракт

## 5. Риски и известные ограничения

- Сгенерированный код — публичный DX
- Рассинхронизация IR и клиента
- Ломающие изменения шаблонов без major

## 6. Файлы в ревью

Исходники (4):

- `src/generate.test.ts`
- `src/generate.ts`
- `src/index.ts`
- `src/writer.ts`

Тесты (1):

- `src/generate.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/client-generator build
pnpm --filter @angarika/client-generator typecheck
pnpm --filter @angarika/client-generator test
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
