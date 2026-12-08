# Ревью: @angarika/migrations

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/migrations`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Порт миграций: discovery .up/.down.sql, checksum, порядок, транзакции, rollback, seeds; SQLite-драйвер в storage-sqlite.

## 2. Публичный API

- `MigrationRunner`
- `Migration`
- `MigrationStore`
- `discoverMigrations`
- `checksum`

## 3. Зависимости и границы

- Runtime: нет runtime-зависимостей (типы)
- Package dependencies: нет
- Peer: нет

## 4. Что смотреть в коде

- Checksum mismatch/duplicate/порядок
- Транзакция на миграцию и откат при ошибке
- Missing down при rollback
- Path traversal/имена файлов
- Идемпотентность и повторный запуск

## 5. Риски и известные ограничения

- Partial apply при DDL вне транзакции (SQLite)
- Секреты/данные в seeds
- Необратимые миграции

## 6. Файлы в ревью

Исходники (9):

- `src/checksum.test.ts`
- `src/checksum.ts`
- `src/discover.test.ts`
- `src/discover.ts`
- `src/errors.ts`
- `src/index.ts`
- `src/runner.test.ts`
- `src/runner.ts`
- `src/types.ts`

Тесты (3):

- `src/checksum.test.ts`
- `src/discover.test.ts`
- `src/runner.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/migrations build
pnpm --filter @angarika/migrations typecheck
pnpm --filter @angarika/migrations test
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
