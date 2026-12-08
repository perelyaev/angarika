# Ревью: @angarika/vue

- **Версия:** 1.5.0
- **Каталог:** `packages/frontend/vue`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Composables над сгенерированным клиентом: plugin/provide/inject, refs, scope dispose, SSR.

## 2. Публичный API

- `createAngarikaPlugin`
- `provideAngarika`
- `useAngarika`
- `useQuery`
- `useMutation`
- `useSubscription`

## 3. Зависимости и границы

- Runtime: peer vue >=3.4 <4; runtime deps нет
- Package dependencies: нет
- Peer: vue

## 4. Что смотреть в коде

- onScopeDispose abort
- watch deps/enabled
- Ref-семантика и SSR
- Subscription cleanup
- Типы consumer fixture

## 5. Риски и известные ограничения

- Захват fetcher в setup
- Vue 3.5 vs 3.4
- Утечки watcher/соединений

## 6. Файлы в ревью

Исходники (12):

- `src/consumer.fixture.ts`
- `src/context.ts`
- `src/index.ts`
- `src/internal.ts`
- `src/provider-ssr.test.ts`
- `src/subscription.test.ts`
- `src/subscription.ts`
- `src/use-mutation.test.ts`
- `src/use-mutation.ts`
- `src/use-query.test.ts`
- `src/use-query.ts`
- `src/ws.fixture.ts`

Тесты (4):

- `src/provider-ssr.test.ts`
- `src/subscription.test.ts`
- `src/use-mutation.test.ts`
- `src/use-query.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/vue build
pnpm --filter @angarika/vue typecheck
pnpm --filter @angarika/vue test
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
