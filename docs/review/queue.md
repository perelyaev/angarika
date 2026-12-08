# Ревью: @angarika/queue

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/queue`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Порт очереди + memory-реализация; at-most-once, без durability.

## 2. Публичный API

- `QueuePort`
- `createMemoryQueue`
- `QueueOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Семантика enqueue/dequeue/ack/nack
- Потеря задач при рестарте (документировано)
- Backpressure/лимиты
- Конкурентные consumer

## 5. Риски и известные ограничения

- Не использовать для критичных задач
- Нет retry/visibility timeout
- Утечки при незавершённых задачах

## 6. Файлы в ревью

Исходники (3):

- `src/index.ts`
- `src/memory.test.ts`
- `src/memory.ts`

Тесты (1):

- `src/memory.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/queue build
pnpm --filter @angarika/queue typecheck
pnpm --filter @angarika/queue test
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
