# Ревью: @angarika/openapi

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/openapi`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Детерминированный генератор OpenAPI-документа из IR: info, paths, schemas, security, errors.

## 2. Публичный API

- `generateOpenApi`
- `OpenApiOptions`
- `OpenApiDocument`

## 3. Зависимости и границы

- Runtime: @angarika/core (типы)
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Детерминизм (порядок ключей/массивов)
- Корректность $ref/схем и operationId
- Ошибки/security/parameters
- Совместимость с 3.1

## 5. Риски и известные ограничения

- Расхождение IR и документа
- Невалидный JSON Schema для отдельных Standard Schema
- Большие схемы/рекурсия

## 6. Файлы в ревью

Исходники (4):

- `src/generate.test.ts`
- `src/generate.ts`
- `src/index.ts`
- `src/types.ts`

Тесты (1):

- `src/generate.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/openapi build
pnpm --filter @angarika/openapi typecheck
pnpm --filter @angarika/openapi test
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
