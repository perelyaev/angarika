# AGENTS.md

Инструкции для агентов и контрибьюторов проекта на Angarika. Этот файл — часть
шаблона `create-angarika`, а не документация фреймворка.

## Структура

- `src/app.ts` — приложение: маршруты и middleware, без запуска сервера.
- `src/server.ts` — запуск сервера и graceful shutdown.
- `angarika.config.ts` — конфиг CLI (app-модуль).
- `package.json` — скрипты `dev`, `build`, `start`, `typecheck`, `test`, `doctor`.
- `tsconfig.json` — строгий TypeScript, ESM.

## Команды

```bash
npm run dev        # tsx src/server.ts
npm run build      # tsc -p tsconfig.build.json
npm test           # vitest run
npm run doctor     # angarika doctor
npm run typecheck  # tsc --noEmit
```

## Как добавить маршрут

```ts
app.get('/users/:id', {
  description: 'Пользователь по id',
  handler: (ctx) => ({ id: ctx.params.id }),
});
```

Схемы — Standard Schema (zod, valibot, arktype). Валидация объявляется на
маршруте, а не внутри хендлера:

```ts
app.post('/users', {
  body: createUserSchema,
  handler: (ctx) => ({ created: ctx.body }),
});
```

После валидации `ctx.body` типизирован по схеме, `ctx.input.query` и
`ctx.input.headers` — по схемам `query`/`headers`. Валидация выполняется после
middleware и до обработчика: при ошибке хендлер не вызывается, клиент получает
`400` с `issues` и `requestId`.

## Артефакты из одного IR

Маршруты — единственный источник правды. Из них генерируются OpenAPI,
типизированный клиент и MCP-инструменты; руками эти файлы не правятся:

```bash
npx angarika generate:openapi   # openapi.json
npx angarika generate:client    # src/generated/client: client.ts, types.ts, errors.ts
npx angarika generate:mcp       # mcp-tools.json — MCP-инструменты из тех же роутов
```

Конвертер схем в JSON Schema — `z.toJSONSchema` для zod; другой валидатор
подключается через `generators.toJsonSchema` в `angarika.config.ts`.

Guards подключаются на маршрут; auth-порт передаётся в `createApp`.

## Как предложить изменение

1. Открой issue: что и зачем, для бага — минимальный воспроизводимый пример.
2. Обсуди рамку до кода: breaking-изменения и новые зависимости — здесь.
3. Сделай fork → PR: одна тема на PR, без попутных рефакторингов.
4. Прогони `npm run typecheck` (и тесты, если они есть); сгенерированные
   файлы регенерируй, а не правь руками.

PR принимаются по согласованию: сначала issue и обсуждение, потом код.
Это не враждебность, а способ не тратить время обеих сторон.

## Правила

- Ядро не должно импортировать `node:*`; Node-специфика — в
  `@angarika/node`.
- Клиент генерируется из IR; не редактируйте сгенерированные файлы руками.
- Детерминированность: одинаковый IR → одинаковые артефакты (важно для гейта).
- Не коммитьте секреты; `.env` — только локально.

## Регенерация клиента

```ts
import { generateClient, writeClient } from '@angarika/client';
import { z } from 'zod';

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});

await writeClient(files, './src/api');
```

Полная документация: https://angarika.ru
