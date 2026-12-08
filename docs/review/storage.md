# Ревью: @angarika/storage

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/storage`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Runtime-neutral порт хранения + MemoryStorage с TTL; основа для storage-* адаптеров.

## 2. Публичный API

- `StoragePort`
- `MemoryStorage`
- `StorageOptions`

## 3. Зависимости и границы

- Runtime: нет runtime-зависимостей
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Семантика get/set/delete/TTL
- Атомарность и конкурентные вызовы
- Ограничения размера/ключей
- Никаких node:*

## 5. Риски и известные ограничения

- Порт не должен протекать деталями SQLite/Redis
- TTL на границе времени
- Утечки памяти

## 6. Файлы в ревью

Исходники (4):

- `src/index.ts`
- `src/memory.contract.test.ts`
- `src/memory.test.ts`
- `src/memory.ts`

Тесты (2):

- `src/memory.contract.test.ts`
- `src/memory.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/storage build
pnpm --filter @angarika/storage typecheck
pnpm --filter @angarika/storage test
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
