# Рендер страниц `page.tsx`

Статус: реализовано в 1.9.0 (`@angarika/render-react`). Это рабочий контракт
пакета; дизайн-ревью и зафиксированные решения — в
[`docs/design/page-render.md`](design/page-render.md).

## Что это

SSR HTML из `app/**/page.tsx`: CLI собирает TSX в `.angarika/pages`, а
renderer на каждый запрос импортирует готовый ESM-модуль, валидирует вход,
вызывает `data()` и рендерит React-компонент. Гидратации, клиентского бандла,
streaming и RSC нет — single-node MVP.

- `react`/`react-dom` — только peer-зависимости (`>=18.2 <20`);
- `dependencies` — только `@angarika/core` (`HttpError`, типы запроса);
- `@angarika/node` не участвует, backend не тянет UI-рантайм;
- все пакеты монорепы остаются на синхронной версии.

## Конвенция страницы

```tsx
// app/products/[id]/page.tsx
import type { PageDataContext } from '@angarika/render-react';

export default function Page({ product }: { product: { name: string } }) {
  return <h1>{product.name}</h1>;
}

export async function data(ctx: PageDataContext) {
  return { product: await loadProduct(ctx.params.id) };
}

export const cache = 'force-cache'; // или 'no-store' (дефолт)
```

- `default` — React-компонент, получает props из `data()`;
- `data(ctx)` — серверная загрузка до рендера; возвращает **props**, не
  ReactNode;
- `validate` — Standard Schema для сырых `params`/`query`;
- `cache` — только `no-store`/`force-cache`; `revalidate` вне MVP;
- `route` — override пути, уже поддержан `route-scan`.

`PageDataContext`:

```ts
interface PageDataContext {
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Headers;
  request: Request;
  signal: AbortSignal;
}
```

`query`: одиночный ключ — строка, повторяющийся — массив. `validate` получает
эти же сырые значения (до `z.coerce`/defaults); результат схемы уходит в
`data()`. Body у страницы нет.

## Пакет

```bash
npm i @angarika/render-react react react-dom
npm i -D esbuild   # только для сборки страниц
```

Экспорты:

| Вход                                 | Что даёт                                                               |
| ------------------------------------ | ---------------------------------------------------------------------- |
| `@angarika/render-react`             | `createPageHandler`, типы `PageDataContext`, `PageModule`, `PageRoute` |
| `@angarika/render-react/build-pages` | `buildPages`, `PAGE_MANIFEST_FILE`, типы manifest                      |

`build-pages` — отдельный вход: основной `dist/index.js` не импортирует
esbuild и не требует его для рантайма.

## Handler

```ts
import { createPageHandler, type PageRoute } from '@angarika/render-react';

const pages: PageRoute[] = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/products/:id', file: 'app/products/[id]/page.tsx' },
];

const pageHandler = createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages, // из route-scan: route + source file
  render: undefined, // по умолчанию renderToString из react-dom/server
  onError: (error, page) => log.error(error, page.file),
  dataTimeoutMs: 10_000,
  cacheMaxAge: 60,
});

app.get('/*', pageHandler); // после API-роутов
```

`handler` принимает настоящий `Request` (тесты, прямой вызов) или ctx-подобный
объект с полем `request` (`Context` ядра). Возвращает `Response`; тип
`PageHandlerResult` дополнительно допускает `RawResponse` для будущего
raw-режима транспорта.

Поиск страницы — по `pathname` среди `pages`. Приоритет: статический сегмент
→ `:param` → `*wildcard`. `*wildcard` ловит и пустой остаток (`/files/*` →
`/files`). Один и тот же файл страницы не должен встречаться дважды — это
ловит `route-scan`.

### Ответы

| Ситуация                                | Статус     | Тело/заголовки                                       |
| --------------------------------------- | ---------- | ---------------------------------------------------- |
| страница в IR, сборка есть              | `200`      | `text/html; charset=utf-8`                           |
| страницы нет в IR                       | `404`      | текст, `no-store`                                    |
| файла сборки нет / модуль не загрузился | `500`      | «запустите сборку страниц»                           |
| `HttpError` из `data`                   | его статус | message, без стека                                   |
| `validate` отклонил вход                | `400`      | JSON `{ ok:false, code:'validation_error', issues }` |
| таймаут `data`                          | `500`      | generic-текст, `signal` абортится                    |
| прочая ошибка `data`/рендера            | `500`      | generic-текст, детали — в `onError`                  |

Стек и причина не попадают в HTML. `onError` вызывается для неожиданных
ошибок (таймаут, data/render, битая сборка); ожидаемые `HttpError` и `400`
валидации — штатные ответы.

### Кэш

- `cache: 'force-cache'` → `Cache-Control: public, max-age=<cacheMaxAge>`;
- запрос с `Cookie` или `Authorization` → `private, no-store` (public не
  выдаётся даже при `force-cache`);
- дефолт — `no-store`; серверного кэша страниц нет.

### Таймаут

`dataTimeoutMs` (дефолт `10_000`, `Infinity` отключает) прерывает только
`data()`. Sync-рендер не прерывается: CPU-bound цикл в компоненте блокирует
процесс — осознанное ограничение MVP.

## Сборка

```bash
angarika pages:build
angarika pages:build --root app --build-dir .angarika/pages
```

`angarika build` вызывает тот же шаг, если `@angarika/render-react` объявлен
в `dependencies`/`devDependencies` проекта. CLI загружает
`@angarika/render-react/build-pages` из `node_modules` проекта, поэтому сам
`@angarika/cli` не зависит от React.

Из кода:

```ts
import { buildPages } from '@angarika/render-react/build-pages';

const manifest = await buildPages({
  root: './app',
  buildDir: './.angarika/pages',
  pages: [{ route: '/', file: 'app/page.tsx' }],
});
```

Правила:

- все `.ts`/`.tsx` из `app/` компилируются в зеркальные `.js`; `[id]`
  сохраняется (`app/products/[id]/page.tsx` → `products/[id]/page.js`);
- `jsx: automatic` форсируется независимо от tsconfig проекта;
- `manifest.json` — версия формата (`1`), `generatorVersion`, SHA-256 каждого
  файла и общий `hash` сборки;
- esbuild грузится лениво; если его нет — `PageBuildError` с инструкцией
  `npm i -D esbuild`, рантайм это не затрагивает;
- `buildDir` очищается перед сборкой.

## Коллизия страницы и API

Страницы участвуют в конфликт-детекте `route-scan`, но **не** попадают в
OpenAPI. Регистрация `app.get('/*', pageHandler)` обязана идти после API-роутов:
`GET /products` выигрывает у `/*`, а `GET /products/9` уходит странице.
Сценарий закреплён тестом в `@angarika/render-react`.

## Границы MVP

- только SSR HTML, без hydration/client bundle;
- без streaming/Suspense;
- без `generateStaticParams`/ISR/`revalidate`;
- без вложенных `layout`/`loading`/`error`;
- без RSC/Server Actions;
- один React-рендер на запрос; кэш данных — ответственность `data`;
- заголовки безопасности остаются в транспорте/`@angarika/cors`.

## Проверка

```bash
pnpm --filter @angarika/render-react test
pnpm --filter @angarika/render-react typecheck
pnpm verify
```

Тесты покрывают props из `data`, params/query, `validate` → `400`, `404`,
отсутствие сборки → `500`, статус `HttpError`, XSS-экранирование, SSR без
`window`, Cache-Control/public suppression, таймаут `data`, коллизию с API и
fixture-сборку TSX → JS → рендер.

## Защиты

- `buildDir` не может совпадать с `root`, содержать его или лежать внутри:
  иначе отказ до `rm` (защита исходников).
- `data()` должна вернуть объект props или `undefined`; массив/строка/число/`null`
  → 500 + `onError`, без молчаливой пустой страницы.

## Watch-режим

`angarika pages:build --watch` делает начальную сборку и пересобирает страницы
при изменениях `.ts`/`.tsx` в `app/`. Debounce 100 мс, сборки сериализованы;
ошибка сборки печатается в stderr и не убивает watcher. SIGINT/SIGTERM
закрывает watcher и выходит после текущей сборки. `--json` — JSON lines
`{event:'build'|'error'}`. Это только пересборка: без HMR и браузерного reload.

Fallback: если recursive `watch` недоступен (или падает), включается polling
по mtime/size; это касается и permission denied/ENOENT — режим остаётся
рабочим, но пересборки идут с задержкой.
