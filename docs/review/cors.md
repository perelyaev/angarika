# Ревью: @angarika/cors

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/cors`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

installCors/cors: allowlist origin, preflight OPTIONS, credentials, Vary, методы/заголовки/max-age.

## 2. Публичный API

- `cors`
- `installCors`
- `CorsOptions`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Credentials + wildcard запрет
- Vary: Origin
- Preflight до guards/валидации
- Чужой origin не получает заголовки
- Ошибки 401/500 сохраняют CORS

## 5. Риски и известные ограничения

- Слишком широкий allowlist
- Preflight через wildcard OPTIONS может конфликтовать с пользовательским OPTIONS
- Кэширование ответов с Vary

## 6. Файлы в ревью

Исходники (2):

- `src/index.test.ts`
- `src/index.ts`

Тесты (1):

- `src/index.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/cors build
pnpm --filter @angarika/cors typecheck
pnpm --filter @angarika/cors test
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
