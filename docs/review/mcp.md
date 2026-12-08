# Ревью: @angarika/mcp

- **Версия:** 1.5.0
- **Каталог:** `packages/backend/mcp`
- **Пакет опубликован:** да, npm `latest`

## 1. Назначение

Генератор MCP tool definitions из IR; mutations по умолчанию выключены.

## 2. Публичный API

- `generateTools`
- `McpOptions`
- `ToolDefinition`

## 3. Зависимости и границы

- Runtime: @angarika/core (типы)
- Package dependencies: @angarika/core
- Peer: нет

## 4. Что смотреть в коде

- Соответствие inputSchema JSON Schema
- Безопасность mutations (явное включение)
- Имена/описания tools
- Детерминизм

## 5. Риски и известные ограничения

- Экспорт mutation-роутов без auth
- Секреты в описаниях/примерах
- Огромные схемы

## 6. Файлы в ревью

Исходники (6):

- `src/index.ts`
- `src/jsonrpc.ts`
- `src/server.test.ts`
- `src/server.ts`
- `src/tools.test.ts`
- `src/tools.ts`

Тесты (2):

- `src/server.test.ts`
- `src/tools.test.ts`

## 7. Как проверить

```bash
pnpm --filter @angarika/mcp build
pnpm --filter @angarika/mcp typecheck
pnpm --filter @angarika/mcp test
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
