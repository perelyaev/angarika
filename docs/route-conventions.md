# Конвенции страниц и маршрутов (`app/`)

CLI сканирует `app/` без исполнения пользовательского кода. Файлы читаются,
экспорты извлекаются из маскированного исходника (комментарии/строки не
считаются кодом).

## Страницы

```text
app/page.tsx                 GET /
app/products/page.tsx        GET /products
app/products/[id]/page.tsx   GET /products/:id
app/products/[id].page.tsx   GET /products/:id   (legacy)
app/docs/page.md             GET /docs
```

`[seg]` → `:seg`, `[...seg]`/`[[...seg]]` → `*seg` (различие optional пока не
кодируется). Плоские `*.page.tsx` помечаются SOURCE=`legacy`.

`page.md` — markdown-страница каталога. Это контент, а не код: `route`-экспорт,
`cache` и `tags` из текста не читаются, маршрут задаёт только каталог. Для
конфликт-детекта `page.md` виден как обычная GET-страница, поэтому
`page.md` + `page.tsx` в одном каталоге — конфликт с обоими путями (сборка
`pages:build` дополнительно проверяет это до очистки buildDir).

## Мутации

Рядом со страницей:

```text
create.ts → POST
update.ts → PATCH
remove.ts → DELETE
```

Если `page.tsx` нет, мутация сама создаёт API-only роут:

```text
app/webhooks/create.ts → POST /webhooks
```

Предупреждения об «осиротевшей» мутации нет: это поддержанный сценарий, а не
опечатка. Опечатку в имени папки ловит конфликт-детект или ревью.

## `route`-экспорт

```ts
export const route = 'GET /custom/:id';
// или
export const route = { method: 'PUT', path: '/custom/:id' };
```

- SOURCE=`override`;
- методы сохраняются буквально: `PUT`, `HEAD`, `OPTIONS` не коэрцятся;
- путь override применяется и к колоцированным мутациям;
- собственный `route`-экспорт мутации **не читается**: метод задаётся
  суффиксом (`create/update/remove`), путь — страницей/каталогом;
- `operationId` выводится из итогового метода и пути, поэтому изменение
  `route`-экспорта легитимно меняет operationId. OpenAPI-снапшоты потребителей
  могут измениться — это осознанно.

## Конфликты

Дубль «метод + путь» валит `route:list` и `angarika build` с обоими файлами и
SOURCE. Это включает:

- override-мутацию против мутации по новому пути;
- API-only мутацию против обычного роута;
- две страницы с одинаковым путём.

## Изменения 1.7.0

- override сохраняет `PUT`/`HEAD`/`OPTIONS` без коэрции (в 1.6 они тихо
  превращались в `PATCH`/`GET`);
- мутации без `page.tsx` создают API-only роуты, а не игнорируются;
- `route`-экспорт страницы задаёт путь её мутациям;
- `--filter` работает и в IR-fallback без `app/`.

`index.page.tsx` трактуется как страница каталога: `app/webhooks/index.page.tsx` → GET /webhooks, без сегмента index.

method в объектной форме — только строковый литерал: { method: 'PUT' }.
Константа/enum/без кавычек не распознаются (fallback GET). Регистр
нормализуется: 'put' → PUT.
