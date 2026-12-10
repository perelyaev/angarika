# 1.9.0 — дизайн render `page.tsx`

Реализовано в 1.9.0 (`@angarika/render-react`); актуальный контракт и
эксплуатация — в [`docs/page-render.md`](../page-render.md).

Цель: серверный рендер страниц из `app/` в HTML. DX-слой «как в Next»,
single-node.

## Пакет

`@angarika/render-react` (peer `react`, `react-dom`), ESM, без `@angarika/node`
в зависимостях. React — только peer, backend его не тянет.

## Конвенция страницы

```tsx
// app/products/[id]/page.tsx
export default function Page({ product }: { product: Product }) {
  return <h1>{product.name}</h1>;
}

export async function data(ctx: PageDataContext) {
  return { product: await loadProduct(ctx.params.id) };
}

export const cache = 'no-store'; // или 'force-cache'
```

- `default` — React-компонент;
- `data(ctx)` — серверная загрузка, вызывается до рендера;
- `validate` — схема `params/query` (Standard Schema), опционально;
- `route` — override пути (уже поддержан сканером);
- `cache` — только `no-store`/`force-cache`; `revalidate` вне тикета.

`PageDataContext`: `{ params, query, headers, request, signal }`. Никакого
`window`/`document`; SSR-контракт.

## Сборка

Node 24 не умеет TSX нативно. Схема:

1. CLI/проект собирает `app/**/*.tsx` в `.angarika/pages/**/*.js`
   (`tsc`/esbuild — выбор проекта, не рендерера);
2. `route-scan` даёт IR: file/method/route/source/operationId;
3. renderer импортирует **собранные** модули, не TSX и не исполняет сканер.

MVP не тащит собственный транспилятор. В dev допускается `tsx`, но это
ответственность CLI, не пакета.

## API

```ts
const handler = createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  render: renderToString, // инъекция для тестов
  onError: (error, page) => log(error),
});

app.get('/*', handler); // после API-роутов
```

- handler ищет страницу по `route-scan` (path → file), проверяет `validate`,
  вызывает `data`, рендерит `default`;
- ответ: `200 text/html; charset=utf-8`, `404` если страницы нет,
  `HttpError` из `data` → соответствующий статус, иначе `500`;
- `cache: 'force-cache'` → `Cache-Control: public, max-age=...` (политика
  задаётся опцией, дефолт `no-store`);
- ошибки не раскрывают стек в HTML; стек — в `onError`.

## Границы MVP

- только SSR HTML, без hydration/client bundle;
- без streaming/Suspense (P2);
- без `generateStaticParams`/ISR/`revalidate`;
- без вложенных layout/loading/error-файлов;
- без RSC/Server Actions;
- один React-рендер на запрос; кэш данных — ответственность `data`.

## Безопасность

- React экранирует текст; `dangerouslySetInnerHTML` — ответственность автора;
- `data` получает `AbortSignal` запроса;
- лимит времени рендера (опция `renderTimeoutMs`, дефолт 10s) → 500;
- заголовки безопасности остаются в транспорте/`@angarika/cors`.

## Тесты

- `data` получает params/query/headers;
- `validate` отклоняет неверный param → 400;
- `HttpError` из data → статус; неизвестная страница → 404;
- XSS-текст экранирован;
- SSR без `window`;
- `cache` выставляет заголовок;
- timeout → 500, `AbortSignal` абортится;
- сборка fixture: TSX → JS → renderer.

## Открытые решения для ревью

1. Сборка TSX — `tsc` проекта или отдельный build-шаг CLI?
2. `data` возвращает props или сразу ReactNode?
3. `validate` на уровне страницы — Standard Schema params/query, без body.
4. Кэш только `no-store`/`force-cache` в MVP?
5. Один пакет `render-react` или сразу `render-vue` (Vue — позже)?

## Решения после design-review

- Сборка: CLI-шаг через esbuild, jsx: automatic форсируется; структура
  pp/** → .angarika/pages/** зеркальная, [id] сохраняются.
- data возвращает **props**, не ReactNode; default получает их.
- alidate: params Record<string,string>, query Record<string,string|string[]>,
  сырые значения до дефолтов; body нет; 400 без internals.
- HttpError берётся из @angarika/core (zero-dep, runtime-neutral);
  зависимость renderer — core, не node.
- orce-cache — только Cache-Control, серверного кэша нет; public не
  выдаётся при Cookie/Authorization; max-age по умолчанию 60 с.
- dataTimeoutMs (не renderTimeout): прерывает только data; sync SSR
  непрерываем, CPU-bound цикл блокирует процесс — ограничение MVP.
- Страница есть в IR, но файла сборки нет → 500 с подсказкой о сборке;
  404 только если страницы нет в IR.
- Страницы участвуют в конфликт-детекте, но **не** включаются в OpenAPI.
- Тест коллизии: pp/products/page.tsx + pp/products/get.ts —
  API-роут регистрируется раньше /*.
- Manifest с версией сборки; renderer не кэширует импорты жёстче CLI.
