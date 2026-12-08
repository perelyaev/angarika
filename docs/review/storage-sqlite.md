# Ревью: @angarika/storage-sqlite

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/storage-sqlite`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

SQLite-адаптер StoragePort, WAL, TTL/cleanup, драйвер миграций.

## 2. Публичный API

- `createSqliteStorage`
- `SqliteStorage`
- `SQLite migration driver`

## 3. Зависимости и границы

- Runtime: @angarika/storage, @angarika/migrations; node:sqlite
- Package dependencies: @angarika/core, @angarika/migrations
- Peer: нет

## 4. Что смотреть в коде

- WAL/ busy_timeout/транзакции
- Параметризованные SQL (инъекции)
- TTL/индексы/размер
- Один writer: конкурентные вызовы
- Миграции: транзакция/откат

## 5. Риски и известные ограничения

- node:sqlite experimental API/Node version
- Блокировки БД
- Миграции на проде без бэкапа

## 6. Файлы в ревью

Исходники (5):

- `src/index.ts`
- `src/migrations.test.ts`
- `src/migrations.ts`
- `src/sqlite.test.ts`
- `src/sqlite.ts`

Тесты (2):

- `src/migrations.test.ts`
- `src/sqlite.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/storage-sqlite build
pnpm --filter @angarika/storage-sqlite typecheck
pnpm --filter @angarika/storage-sqlite test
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
