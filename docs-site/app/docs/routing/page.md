# Маршруты

`app/` — файловая конвенция поверх того же IR, который строит CLI. Сканер
читает файлы без исполнения пользовательского кода: файл, метод, путь,
`operationId`. По IR работают `route:list`, OpenAPI, клиент и MCP.

## Файлы и маршруты

```text
app/page.tsx                 GET /
app/products/page.tsx        GET /products
app/products/[id]/page.tsx   GET /products/:id
app/products/[id].page.tsx   GET /products/:id     (legacy)
app/webhooks/index.page.tsx  GET /webhooks
app/docs/page.md             GET /docs
```

- `[seg]` → `:seg`;
- `[...seg]` и `[[...seg]]` → `*seg` (optional-различие пока не кодируется);
- `index.page.tsx` — страница каталога, без сегмента `index`;
- плоские `*.page.tsx` помечаются `legacy`;
- `page.md` задаёт маршрут только каталогом; `route`/`cache`/`tags` из текста
  markdown не читаются.

Проверка:

```bash
angarika route:list
angarika route:list --filter products
angarika route:list --verbose
```

Таблица `FILE / METHOD / ROUTE / SOURCE`; `--verbose` добавляет
`operationId`, `cache`, `tags`.

## Мутации

`create.ts`, `update.ts`, `remove.ts` рядом со страницей дают `POST`, `PATCH`,
`DELETE` по тому же пути:

```text
app/products/create.ts       POST   /products
app/products/[id]/update.ts  PATCH  /products/:id
app/products/[id]/remove.ts  DELETE /products/:id
```

Если `page.tsx` нет, мутация сама создаёт API-only роут:

```text
app/webhooks/create.ts → POST /webhooks
```

Это поддержанный сценарий, а не опечатка: страница для API не нужна.

## Переопределение пути

```ts
export const route = 'GET /custom/:id';
// или
export const route = { method: 'PUT', path: '/custom/:id' };
```

- `SOURCE=override`;
- путь override применяется и к колоцированным мутациям;
- метод — **строковый литерал**: `'PUT'`, `'HEAD'`, `'OPTIONS'` сохраняются
  буквально; константа/enum/без кавычек не распознаются и дают fallback `GET`;
- регистр нормализуется **только в объектной форме**: `{ method: 'put' }` → `PUT`.
  В строковой форме метод обязан быть заглавным; `'put /x'` даёт fallback `GET`
  (осознанное исключение: нелитеральный/невалидный экспорт трактуется как
  страница, а не ошибка сканера);
- собственный `route`-экспорт мутации не читается: метод задаёт суффикс файла;
- `operationId` выводится из итогового метода и пути, поэтому override меняет
  OpenAPI.

## Конфликты

Дубль «метод + путь» валит `route:list` и `angarika build` с обоими файлами и
источником (`convention`/`override`/`legacy`). Правило ловит:

- две страницы с одинаковым путём;
- override-мутацию против мутации по новому пути;
- API-only мутацию против обычного роута;
- `page.md` + `page.tsx` в одном каталоге.

Страницы участвуют в конфликт-детекте, но не попадают в OpenAPI: HTML-роуты не
являются машинным контрактом.

## Что дальше

- [Очереди](/docs/queue) — фоновые задачи;
- [React и страницы](/docs/react) — layouts и markdown;
- [CLI](/docs/cli) — `route:list`, `pages:build`, генераторы.
