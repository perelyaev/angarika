# Ревью: @angarika/file-server

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/static`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

serveStatic: безопасное разрешение путей, MIME, ETag/Last-Modified, 304, HEAD, Range, cache-control.

## 2. Публичный API

- `serveStatic`
- `StaticOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Traversal/симлинки/dotfiles/encoded paths
- Range/HEAD/304 и Content-Length
- MIME и nosniff
- Ошибки open/stat → 404/500
- Отсутствие утечки fd

## 5. Риски и известные ограничения

- Security-critical path resolution
- Windows пути/регистр
- Кэш и immutable для хешированных ассетов

## 6. Файлы в ревью

Исходники (4):

- `src/index.test.ts`
- `src/index.ts`
- `src/resolve.test.ts`
- `src/resolve.ts`

Тесты (2):

- `src/index.test.ts`
- `src/resolve.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/file-server build
pnpm --filter @angarika/file-server typecheck
pnpm --filter @angarika/file-server test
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
