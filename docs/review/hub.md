# Ревью: @angarika/hub

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/hub`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Комнаты, broadcast, presence/history/replay в памяти одного процесса.

## 2. Публичный API

- `createHub`
- `Hub`
- `Room`
- `HubOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Изоляция комнат и авторизация join
- Backpressure при broadcast
- History/replay: лимиты и TTL
- Удаление пустых комнат, утечки

## 5. Риски и известные ограничения

- Только single-process: нет Redis/sticky
- Память под history
- Медленный клиент блокирует broadcast

## 6. Файлы в ревью

Исходники (5):

- `src/broker.test.ts`
- `src/broker.ts`
- `src/hub.test.ts`
- `src/hub.ts`
- `src/index.ts`

Тесты (2):

- `src/broker.test.ts`
- `src/hub.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/hub build
pnpm --filter @angarika/hub typecheck
pnpm --filter @angarika/hub test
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
