# Ревью: @angarika/react

- **Версия:** 1.5.0
- **Каталог:** `packages/frontend/react`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Хуки над сгенерированным клиентом: provider, useQuery, useMutation, useSubscription; abort/stale/SSR.

## 2. Публичный API

- `AngarikaProvider`
- `useAngarika`
- `useQuery`
- `useMutation`
- `useSubscription`

## 3. Зависимости и границы

- Runtime: peer react >=18.2 <20; runtime deps нет
- Package dependencies: нет
- Peer: react

## 4. Что смотреть в коде

- Abort на unmount/deps/refetch
- Stale-защита и StrictMode
- SSR: никаких window/fetch
- Типы consumer fixture
- Subscription cleanup/send/close

## 5. Риски и известные ограничения

- Не кэш/дедупликация (не сравнивать с TanStack)
- React 19 совместимость
- Утечки соединений

## 6. Файлы в ревью

Исходники (13):

- `src/consumer.fixture.ts`
- `src/context.tsx`
- `src/index.ts`
- `src/internal.ts`
- `src/provider-ssr.test.tsx`
- `src/subscription.test.tsx`
- `src/subscription.ts`
- `src/use-latest-ref.ts`
- `src/use-mutation.test.tsx`
- `src/use-mutation.ts`
- `src/use-query.test.tsx`
- `src/use-query.ts`
- `src/ws.fixture.ts`

Тесты (4):

- `src/provider-ssr.test.tsx`
- `src/subscription.test.tsx`
- `src/use-mutation.test.tsx`
- `src/use-query.test.tsx`

## 7. Как проверить

```bash
pnpm --filter @angarika/react build
pnpm --filter @angarika/react typecheck
pnpm --filter @angarika/react test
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
