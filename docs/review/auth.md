# Ревью: @angarika/auth

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/auth`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

JWT-порт/реализация, подпись/проверка, principal, guards для роутов.

## 2. Публичный API

- `createJwtAuth`
- `JwtAuthOptions`
- `Principal`
- `AuthPort`

## 3. Зависимости и границы

- Runtime: @angarika/core
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Алгоритмы (HS/RS), проверка alg/iss/aud/exp/nbf
- Секреты и ротация ключей
- Размер/формат токена, clock skew
- Ошибки 401 vs 403 без утечек

## 5. Риски и известные ограничения

- Криптография: не принимать alg=none/неверный ключ
- Секреты не логировать
- Timing-safe сравнение где применимо

## 6. Файлы в ревью

Исходники (4):

- `src/auth.ts`
- `src/index.ts`
- `src/jwt.test.ts`
- `src/jwt.ts`

Тесты (1):

- `src/jwt.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/auth build
pnpm --filter @angarika/auth typecheck
pnpm --filter @angarika/auth test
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
