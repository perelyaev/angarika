# Маршруты

CLI сканирует `app/` без исполнения пользовательского кода и строит IR: файл,
метод, путь и `operationId`. По IR работают `route:list`, OpenAPI, клиент и
MCP-инструменты.

## Файлы и маршруты

```text
app/page.tsx                 GET /
app/products/page.tsx        GET /products
app/products/[id]/page.tsx   GET /products/:id
app/products/[id].page.tsx   GET /products/:id   (legacy)
app/docs/page.md             GET /docs
```

`[seg]` превращается в `:seg`, `[...seg]` и `[[...seg]]` — в `*seg`. Вложенные
каталоги дают сегменты пути, `route`-экспорт перебивает конвенцию:

```ts
export const route = 'GET /custom/:id';
// или
export const route = { method: 'PUT', path: '/custom/:id' };
```

## Мутации

`create.ts`, `update.ts`, `remove.ts` рядом со страницей дают `POST`, `PATCH` и
`DELETE` по тому же пути. Если страницы нет, мутация создаёт API-only роут:

```text
app/webhooks/create.ts → POST /webhooks
```

## Переопределение пути

`route`-экспорт страницы задаёт путь и её колоцированным мутациям. Методы
сохраняются буквально: `PUT`, `HEAD`, `OPTIONS` не коэрцятся. `operationId`
выводится из итогового метода и пути, поэтому изменение override легитимно
меняет OpenAPI.

## Конфликты

Дубль «метод + путь» валит `route:list` и `angarika build` с обоими файлами и
источником (`convention`/`override`/`legacy`). Это же правило ловит
`page.md` + `page.tsx` в одном каталоге. Страницы участвуют в конфликт-детекте,
но не попадают в OpenAPI.
