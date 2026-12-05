# AGENTS.md

Инструкции для агентов и контрибьюторов проекта на Angarika. Этот файл — часть
шаблона `create-angarika-backend`, а не документация фреймворка.

## Структура

- `src/app.ts` — приложение: маршруты, middleware, запуск сервера.
- `package.json` — скрипты `dev`, `start`, `typecheck`.
- `tsconfig.json` — строгий TypeScript, ESM.

## Команды

```bash
npm run dev        # tsx src/app.ts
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
  handler: (ctx) => ({ created: ctx.input.body }),
});
```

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
  `@angarika/backend-node`.
- Клиент генерируется из IR; не редактируйте сгенерированные файлы руками.
- Детерминированность: одинаковый IR → одинаковые артефакты (важно для гейта).
- Не коммитьте секреты; `.env` — только локально.

## Регенерация клиента

```ts
import { generateClient, writeClient } from '@angarika/backend-client';
import { z } from 'zod';

const files = generateClient(app.routes(), {
  toJsonSchema: (schema) => z.toJSONSchema(schema),
});

await writeClient(files, './src/api');
```

Полная документация: https://angarika.ru
