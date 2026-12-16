# Ревью: @angarika/testing

- **Версия:** 1.10.0
- **Каталог:** `packages/backend/testing`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

MemoryTransport и переиспользуемые контракт-сьюты для портов, включая очередь.

## 2. Публичный API

- `MemoryTransport`
- `describeStorageContract`
- `describeRateLimitContract`
- `describeQueuePortContract`
- `describeAtLeastOnceQueueContract`
- `contract helpers`

## 3. Зависимости и границы

- Runtime: @angarika/core, vitest (peer)
- Package dependencies: @angarika/core
- Peer: vitest

## 4. Что смотреть в коде

- Контракт-сьюты не тестируют реализацию, а только порт
- Изоляция состояния между тестами
- Понятные ошибки при нарушении контракта

## 5. Риски и известные ограничения

- Сьюты должны быть строгими, но не диктовать детали реализации
- Версии vitest

## 6. Файлы в ревью

Исходники (6):

- `src/index.ts`
- `src/memory-transport.test.ts`
- `src/memory-transport.ts`
- `src/rate-limit-contract.ts`
- `src/storage-contract.ts`
- `src/queue-contract.ts`

Тесты (1):

- `src/memory-transport.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/testing build
pnpm --filter @angarika/testing typecheck
pnpm --filter @angarika/testing test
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
