# Ревью: @angarika/node

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/node`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

node:http-адаптер: serve()/listen alias, преобразование Request/Response, trusted proxies, body/header limits, security headers, graceful shutdown.

## 2. Публичный API

- `serve`
- `listen (deprecated alias)`
- `stderrLogger`
- `NodeServerHandle`

## 3. Зависимости и границы

- Runtime: только @angarika/core; без ws
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- resolveClientIp: single XFF fast path и multi-hop security
- Лимиты тела/заголовков: 413/431 и закрытие сокета
- Security headers на всех ответах, включая 413/404/health
- Graceful shutdown и keep-alive
- Fast mode: заголовки/статус/тело идентичны обычному пути

## 5. Риски и известные ограничения

- XFF anti-spoof: ошибка = обход rate-limit
- Windows: сигналы/сокеты/пути
- serve/listen alias не должен расходиться

## 6. Файлы в ревью

Исходники (9):

- `src/crypto.ts`
- `src/index.test.ts`
- `src/index.ts`
- `src/logger.test.ts`
- `src/logger.ts`
- `src/shutdown.test.ts`
- `src/state.test.ts`
- `src/test/raw-client.ts`
- `src/transport.test.ts`

Тесты (5):

- `src/index.test.ts`
- `src/logger.test.ts`
- `src/shutdown.test.ts`
- `src/state.test.ts`
- `src/transport.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/node build
pnpm --filter @angarika/node typecheck
pnpm --filter @angarika/node test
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
