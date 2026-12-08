# Ревью: @angarika/rate-limit

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/rate-limit`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Порт rate limit + memory fixed-window с maxKeys и инкрементальным sweep; middleware.

## 2. Публичный API

- `RateLimitPort`
- `createMemoryRateLimit`
- `rateLimit middleware`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Окно/границы/сброс
- maxKeys и eviction
- Инкрементальный sweep и p99
- Идентификация клиента (ctx.ip)
- 429 и Retry-After

## 5. Риски и известные ограничения

- Single-process только
- Spoofing IP при неверной настройке proxies
- Память при ротации ключей

## 6. Файлы в ревью

Исходники (5):

- `src/contract.test.ts`
- `src/index.test.ts`
- `src/index.ts`
- `src/memory.ts`
- `src/middleware.ts`

Тесты (2):

- `src/contract.test.ts`
- `src/index.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/rate-limit build
pnpm --filter @angarika/rate-limit typecheck
pnpm --filter @angarika/rate-limit test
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
