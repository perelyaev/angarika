# Ревью: @angarika/metrics

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/metrics`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Счётчики/гистограмма HTTP, contact counter, build_info, loopback metrics server, numeric hot-path keys.

## 2. Публичный API

- `Metrics`
- `startMetricsServer`
- `RequestMetricsPort`

## 3. Зависимости и границы

- Runtime: @angarika/core (типы)
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Формат Prometheus 0.0.4 и HELP/TYPE
- Кардинальность меток (нет path/user)
- Numeric key encoding/рендер
- Mount только loopback
- Lifecycle/close

## 5. Риски и известные ограничения

- Утечка кардинальности
- Порт наружу
- Расхождение метрик с реальными запросами

## 6. Файлы в ревью

Исходники (2):

- `src/index.test.ts`
- `src/index.ts`

Тесты (1):

- `src/index.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/metrics build
pnpm --filter @angarika/metrics typecheck
pnpm --filter @angarika/metrics test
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
