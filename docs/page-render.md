# Рендер страниц `page.tsx` и `page.md`

Статус: базовый рендер — 1.9.0, layouts и markdown — 1.9.5
(`@angarika/render`). Это рабочий контракт пакета; дизайн-ревью и
зафиксированные решения — в [`docs/design/page-render.md`](design/page-render.md)
и [`docs/design/layouts-markdown.md`](design/layouts-markdown.md).

## Что это

SSR HTML из `app/`: CLI собирает TSX через esbuild и `page.md` через `marked`
в `.angarika/pages`, а renderer на каждый запрос импортирует готовый ESM-модуль,
валидирует вход, вызывает `data()`, рендерит страницу и оборачивает её в
цепочку `layout.tsx`. Гидратации, клиентского бандла, streaming и RSC нет —
single-node MVP.

- `react`/`react-dom` — только peer-зависимости (`>=19 <20`);
- `dependencies` — `@angarika/core` (`HttpError`, типы запроса) и `marked`
  (только build-часть, runtime получает готовый HTML);
- `esbuild` — optional peer, нужен только для сборки `.ts`/`.tsx`;
- `@angarika/node` не участвует, backend не тянет UI-рантайм;
- все пакеты монорепы остаются на синхронной версии.

## Конвенция страницы

```tsx
// app/products/[id]/page.tsx
import type { PageDataContext } from '@angarika/render';

export default function Page({ product }: { product: { name: string } }) {
  return <h1>{product.name}</h1>;
}

export async function data(ctx: PageDataContext) {
  return { product: await loadProduct(ctx.params.id) };
}

export const cache = 'force-cache'; // или 'no-store' (дефолт)
```

```ts
import { notFound, redirect } from '@angarika/render';

export async function data({ params }: PageDataContext) {
  const product = await loadProduct(params.id);
  if (product === null) notFound();
  if (product.movedTo !== undefined) redirect(product.movedTo, 308);
  return { product };
}
```

- `default` — React-компонент, получает props из `data()` и рендерит
  **фрагмент**: документ (`<!doctype html>/<html>/<head>/<body>`) принадлежит
  корневому layout;
- `data(ctx)` — серверная загрузка до рендера; возвращает **props**, не
  ReactNode;
- `validate` — Standard Schema для сырых `params`/`query`;
- `cache` — только `no-store`/`force-cache`; `revalidate` — ISR в секундах;
- `metadata` — `{ title?, description?, robots? }`; `generateMetadata(ctx)` —
  динамические метаданные (таймаут `dataTimeoutMs`). Значения попадают в
  `PageLayoutProps.metadata`, а без root layout — в `<title>`/`<meta name="description">`;
- `layout.tsx` может экспортировать `metadata`: это defaults для страниц
  (root → leaf), `metadata`/`generateMetadata` страницы перекрывает их;
- `notFound()` из `data()`/рендера отдаёт 404 через root `not-found.tsx`;
  `redirect(location, status?)` — 3xx (`303`/`307`/`308`, по умолчанию `307`)
  с `Location`; location кодируется, control-символы отклоняются;
  это **open redirect** — не подставляйте недоверенный ввод; оба работают в
  SSR-страницах, не в статической генерации;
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

## Layouts

```text
app/layout.tsx                      # корневой (опционально)
app/docs/layout.tsx                 # вложенный (опционально)
app/docs/getting-started/page.tsx   # страница
```

- `layout.tsx` экспортирует `default` — React-компонент с
  `{ children, pathname }`; `pathname` — фактический путь запроса, read-only
  инъекция для активной навигации;
- layout применяется ко всем страницам своего каталога и вложенных;
- порядок обёртки: корневой → … → ближайший к странице;
- `data`/`validate`/`cache` у layout нет: только разметка и статические props;
- `error.tsx` — ближайший к странице error boundary: при ошибке рендера
  получает `{ error, reset }`, оборачивается в layout-цепочку и отдаётся с
  `500`/`no-store`; `reset` — заглушка, новый запрос рендерит заново;
- корневой `not-found.tsx` — 404-страница по умолчанию для путей вне IR:
  получает `{ pathname }`, рендерится в root layout с `404`/`no-store`;
  опция `notFound` имеет приоритет;
- build компилирует `layout.tsx` в зеркальный `layout.js` рядом с `page.js`;
- **корневой layout владеет документом**: возвращает `<html>`, `<head>`,
  `<body>`; handler добавляет `<!doctype html>`, потому что React не умеет
  рендерить doctype;
- если корневого layout нет, handler оборачивает фрагмент в minimal default
  shell с `<title>` из markdown/имени страницы (HTML-экранирование);
- вложенный layout, вернувший `<html>`, — ошибка 500 с понятным сообщением:
  документ уже содержит `<html>` (или default shell его добавит).

```tsx
// app/layout.tsx
export default function RootLayout({ children, pathname }: PageLayoutProps) {
  return (
    <html lang="ru">
      <head>
        <title>Docs</title>
      </head>
      <body>
        <nav data-current={pathname}>…</nav>
        {children}
      </body>
    </html>
  );
}

// app/docs/layout.tsx
export default function DocsLayout({ children }: PageLayoutProps) {
  return <section className="docs">{children}</section>;
}
```

Ограничения MVP: без `loading.tsx`/`error.tsx`/template, без layout-параметров,
без отдельных layout-данных.

## Markdown-страницы

```md
<!-- app/docs/getting-started/page.md -->

# Getting started

Текст с [ссылкой](/docs), списками, таблицами и code fence.
```

- `page.md` — полноценная страница наравне с `page.tsx`;
- build читает markdown и генерирует зеркальный `page.js`, экспортирующий
  `{ html, title? }` (не JSX);
- handler рендерит `html` через `dangerouslySetInnerHTML` **внутрь layout**;
- заголовки получают slugify `id` на этапе build: `# Getting started` →
  `<h1 id="getting-started">`; повторы получают `-1`, `-2`;
- `title` — plain text первого `#`; если заголовка нет, default shell берёт имя
  страницы из pathname;
- поддержка: заголовки, списки, code fence, ссылки, изображения, таблицы,
  blockquote, сырой HTML;
- markdown считается доверенным (контент репозитория); sanitizer для
  пользовательского контента — отдельный тикет;
- без MDX, без frontmatter-схемы; подсветка кода — P2, в MVP `<pre><code>`;
- `page.md` и `page.tsx` в одном каталоге — конфликт сборки с обоими путями,
  не «последний победил».

## Пакет

```bash
npm i @angarika/render react react-dom
npm i -D esbuild   # только для сборки .ts/.tsx
```

Экспорты:

| Вход                           | Что даёт                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `@angarika/render`             | `createPageHandler`, `createReactRenderer`, порт `PageRenderer`, типы `PageDataContext`, `PageModule`, `PageLayoutProps`, `PageDebugInfo` |
| `@angarika/render/build-pages` | `buildPages`, `watchPages`, `PAGE_MANIFEST_FILE`, типы manifest                                                                           |

`build-pages` — отдельный вход: основной `dist/index.js` не импортирует
esbuild/marked и не требует их для рантайма.

## Handler

```ts
import { createPageHandler, type PageRoute } from '@angarika/render';

const pages: PageRoute[] = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/docs', file: 'app/docs/page.md' },
  { route: '/products/:id', file: 'app/products/[id]/page.tsx' },
];

const pageHandler = createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages, // из route-scan: route + source file
  // renderer не задан → createReactRenderer() (renderToString)
  onError: (error, page) => log.error(error, page.file),
  debug: (info) => log.debug(info.layouts), // layout-цепочка root → leaf
  notFound: { route: '/404', file: 'app/404/page.tsx' }, // кастомная 404
  dataTimeoutMs: 10_000,
  cacheMaxAge: 60,
  revalidateMaxEntries: 500, // ISR-кэш в памяти
  revalidateDir: '.angarika/isr', // переживает рестарт
});

app.get('/*', pageHandler); // после API-роутов
```

### Streaming SSR

`createPageHandler({ ..., streaming: true })` отдаёт layout-shell сразу, а
страницу — после `data()`; fallback берётся из ближайшего `loading.tsx`
(или `Загрузка…`). Требуется React 19; ответ всегда `no-store`, ISR не
применяется. Ошибка `data()` после отправки shell не меняет статус: React
переходит к клиентскому восстановлению с digest `stream-error`, а текст
исключения остаётся только в `onError`. Для критичных страниц оставляйте
обычный (не streaming) режим.

### `src/app` runtime

`mountAppRouter` регистрирует `route.ts` из собранного `buildDir` и монтирует
страницы одним catch-all:

```ts
import { scanApp } from '@angarika/approuter';
import { mountAppRouter } from '@angarika/render';

const { routes } = await scanApp('src/app');
await mountAppRouter({
  app,
  root: 'src/app',
  buildDir: '.angarika/pages',
  routes,
});
app.start(); // после mountAppRouter
```

`<root>/middleware.ts` (внутри `src/app`, не в корне проекта) с
`export default (ctx, next) => …` монтируется `mountAppRouter` до маршрутов;
отключить — `middleware: false`. Возврат игнорируется: нужен `await next()`
(иначе 204), `throw HttpError` или `ctx.setResponseHeader`; `return new
Response(...)` не работает.

`<root>/sitemap.ts` и `<root>/robots.ts` монтируются как `/sitemap.xml` и
`/robots.txt`:

```ts
// sitemap.ts
export default () => [{ url: 'https://angarika.ru/', changeFrequency: 'weekly', priority: 1 }];

// robots.ts
export default () => ({
  rules: { userAgent: '*', allow: '/', disallow: '/admin' },
  sitemap: 'https://angarika.ru/sitemap.xml',
});
```

`<loc>` обязан быть абсолютным `http(s)` URL; control-символы в robots
запрещены. Ответы отдаются с `Cache-Control: public, max-age=0,
must-revalidate`; отключить маршруты — `metadataRoutes: false`. Лимиты:
50 000 URL на файл и 2048 байт на `<loc>`.

`route.ts` экспортирует HTTP-методы `(request: RequestLike, ctx: Context) =>
Response|unknown`. `request` — `RequestLike` (в fast-режиме Node это не web
`Request`): есть `text()`, `arrayBuffer()`, `headers`, но **нет** `json()`;
используйте `ctx.body()` (JSON при `application/json`) или
`JSON.parse(await request.text())`. Страницы обслуживает `createPageHandler`;
API-маршруты всегда регистрируются раньше catch-all. Перед запуском нужен
`angarika pages:build`.

`catchAll` — IR-метаданные сканера. Runtime-семантика `*` в ядре — «остаток
пути, в том числе пустой», поэтому `[...slug]` и `[[...slug]]` обслуживают и
родительский путь; отдельная регистрация родителя для optional избыточна.

### Порт рендера

R2: рендер — объект `PageRenderer` с методом `render(element)`.
`createReactRenderer()` — реализация на `react-dom/server`; свой порт
подключается через `renderer`, старый `render` сохранён для совместимости.
Передавать оба нельзя — `TypeError`.

```ts
import { createPageHandler, createReactRenderer } from '@angarika/render';

createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
  renderer: createReactRenderer(), // или своя реализация PageRenderer
});
```

`handler` принимает настоящий `Request` (тесты, прямой вызов) или ctx-подобный
объект с полем `request` (`Context` ядра). Возвращает `Response`; тип
`PageHandlerResult` дополнительно допускает `RawResponse` для будущего
raw-режима транспорта.

Поиск страницы — по `pathname` среди `pages`. Приоритет: статический сегмент
→ `:param` → `*wildcard`. `*wildcard` ловит и пустой остаток (`/files/*` →
`/files`). Один и тот же файл страницы не должен встречаться дважды — это
ловит `route-scan`.

Handler находит собранный модуль по `file` страницы в `buildDir`, а layout-цепочку
— по каталогам этого модуля: `layout.js`, `docs/layout.js`, … до каталога
страницы. Отсутствие layout не ошибка; отсутствие страницы — 404. `debug`
получает `{ pathname, page, markdown, title?, layouts }` с путями layout
относительно `buildDir` в порядке root → ближайший к странице.

Если маршрута нет в `pages` и задан `notFound`, handler рендерит эту страницу
напрямую — в её собственной layout-цепочке, с `status 404` и `no-store`.
`notFound` не добавляется в `pages` и не ищется повторно, поэтому её route
(например, `/404`) не делает 404 рекурсивным. Без `notFound` ответ остаётся
текстовым.

### Ответы

| Ситуация                                | Статус     | Тело/заголовки                                       |
| --------------------------------------- | ---------- | ---------------------------------------------------- |
| страница в IR, сборка есть              | `200`      | `text/html; charset=utf-8`                           |
| страницы нет в IR, есть `notFound`      | `404`      | HTML `notFound` в layout, `no-store`                 |
| страницы нет в IR, нет `notFound`       | `404`      | текст, `no-store`                                    |
| файла сборки нет / модуль не загрузился | `500`      | «запустите сборку страниц»                           |
| layout не экспортирует `default`        | `500`      | подсказка о сборке                                   |
| layout вернул `<html>` внутри обёртки   | `500`      | понятное сообщение, без стека                        |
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
- `export const revalidate = 60` включает ISR: свежий ответ отдаётся из
  памяти, после истечения — stale-ответ плюс фоновое обновление
  (`stale-while-revalidate`); запросы с `Cookie`/`Authorization` всегда
  рендерятся заново, ответы получают `Vary: Cookie, Authorization`;
- ISR-ключ — URL с query; другие заголовки не учитываются, поэтому ISR
  подходит только страницам без персонализации по `Accept-Language`/UA;
  вытеснение — FIFO, лимит `revalidateMaxEntries`; кэш только in-memory;
- single-flight холодного рендера склеивает только запросы с одинаковыми
  URL и заголовками; персонализированные (`Cookie`/`Authorization`) идут
  напрямую;
- `revalidateDir` включает дисковый ISR: HTML пишется атомарно
  (`tmp` → `rename`) и гидратируется при создании handler; ошибки диска
  не ломают ответы (best-effort). Каталог должен быть локальным и
  недоступным на запись другим процессам: при гидратации принимаются только
  файлы с именем `sha256(ключ).json`, чужие/битые/лишние удаляются;
- `export const tags = ['docs']` помечает запись для `revalidateTag`;
  `revalidatePath('/docs')` (или `('layout')` для поддерева) и
  `revalidateTag('docs')` из `@angarika/render` сбрасывают ISR в текущем
  процессе и удаляют дисковые файлы;
- если у страницы одновременно `cache: 'force-cache'` и `revalidate`,
  приоритет у ISR, `cacheMaxAge` не применяется;
- дефолт — `no-store`; markdown-модуль экспортирует только `html`/`title`,
  поэтому всегда отдаётся с `no-store`.

### Таймаут

`dataTimeoutMs` (дефолт `10_000`, `Infinity` отключает) прерывает только
`data()`. Sync-рендер не прерывается: CPU-bound цикл в компоненте блокирует
процесс — осознанное ограничение MVP.

### Server actions

Страница может экспортировать `actions`: обычные формы работают без
клиентского JS и без RSC.

```tsx
// app/feedback/page.tsx
export const actions = {
  async subscribe(context) {
    const email = String(context.formData.get('email') ?? '');
    if (!email.includes('@')) throw new HttpError(400, 'Нужен email');
    await saveSubscriber(email);
    revalidatePath('/feedback');
  },
};
```

```tsx
<form method="post">
  <input type="hidden" name="$action" value="subscribe" />
  <input name="email" type="email" required />
  <button type="submit">Подписаться</button>
</form>
```

`POST` с полем `$action` загружает модуль страницы и вызывает функцию до
рендера. Контекст — тот же, что у `data()`, плюс `formData`. Действие может
вернуть `Response` (свой статус и тело), иначе handler отвечает `303` на тот
же путь — форма переживает перезагрузку.

Защиты: action принимается только с `POST` и только со своего `origin`
(`origin`/`sec-fetch-site`), body — `application/x-www-form-urlencoded` или
`multipart/form-data`. Неизвестное имя — `404`, отсутствие `$action` — `400`,
чужой origin — `403`, другой content-type — `415`, markdown-страница — `405`.

## Статическая генерация (SSG)

R3: `renderStaticPages` рендерит страницы из IR `@angarika/approuter` в
готовый HTML без HTTP-сервера.

```ts
import { scanApp } from '@angarika/approuter';
import { renderStaticPages, writeStaticPages } from '@angarika/render';

const { routes } = await scanApp('src/app');
const pages = routes
  .filter((route) => route.kind === 'page')
  .map((route) => ({ path: route.path, file: route.file }));

const results = await renderStaticPages({
  root: './src/app',
  buildDir: './.angarika/pages',
  pages,
  origin: 'https://angarika.ru', // URL для `data()`
  // Для CI: падать, если остался динамический маршрут без generateStaticParams.
  strict: true,
  // Либо собрать список пропусков и решить в приложении:
  // onSkip: ({ path, reason }) => console.warn(path, reason),
});

await writeStaticPages(results, './dist'); // /about → dist/about/index.html
```

```ts
// app/posts/[id]/page.tsx
export function generateStaticParams() {
  return [{ id: '1' }, { id: '2' }];
}

export async function data({ params }: PageDataContext) {
  return { post: await loadPost(params.id) };
}
```

`generateStaticParams` возвращает массив объектов со строковыми значениями:
`{ id: '1' }` для `:id`, `{ '*': 'a/b' }` для `*`. Значения с `/`, `\\`,
`..`, `.` или `\0` отклоняются `PageBuildError`; пустой wildcard даёт
родительский путь. Динамические сегменты кодируются (`a?b` → `a%3Fb`,
`a*b` → `a%2Ab`), дубликаты итоговых путей — `PageBuildError`, а генератор
ограничен тем же `dataTimeoutMs`, что и `data()`.

- модули берутся из `buildDir` (их собрал `pages:build`), layout-цепочка —
  по каталогам собранной страницы;
- `data()` получает синтетический `Request` с `origin`, `params` раскрытого
  маршрута и пустой `query`;
- динамические маршруты (`:id`, `*`) раскрываются через
  `generateStaticParams` из собранного модуля страницы; `data()` получает
  конкретные `params`. Без генератора маршрут пропускается
  (`onSkip({ reason: 'dynamic' })`), пустой список — `reason: 'empty'`;
  `strict: true` превращает оба случая в `PageBuildError`;
- `/` → `index.html`, `/about` → `about/index.html`.
- `data()` прерывается по `dataTimeoutMs`; `origin` по умолчанию
  `http://localhost`, если задан — обязан быть абсолютным URL;
- `writeStaticPages` не пишет за пределы `outDir` — путь с `..` даёт
  `PageBuildError`.
- `file` в `pages` — путь относительно `root` (`page.tsx`) или с префиксом
  `src/app/`/`app/`; префикс срезается, чтобы `root` мог быть `src/app`.

## Сборка

```bash
angarika pages:build
angarika pages:build --root app --build-dir .angarika/pages
```

`angarika build` вызывает тот же шаг, если `@angarika/render` объявлен
в `dependencies`/`devDependencies` проекта. CLI загружает
`@angarika/render/build-pages` из `node_modules` проекта, поэтому сам
`@angarika/cli` не зависит от React.

Из кода:

```ts
import { buildPages } from '@angarika/render/build-pages';

const manifest = await buildPages({
  root: './app',
  buildDir: './.angarika/pages',
  pages: [{ route: '/docs', file: 'app/docs/page.md' }],
});
```

Правила:

- все `.ts`/`.tsx` из `app/` компилируются в зеркальные `.js`; `[id]`
  сохраняется (`app/products/[id]/page.tsx` → `products/[id]/page.js`);
- `page.md` рендерится `marked` в зеркальный `.js` с экспортами
  `{ html, title? }`; React в этот модуль не попадает;
- `jsx: automatic` форсируется независимо от tsconfig проекта;
- `manifest.json` — версия формата (`1`), `generatorVersion`, SHA-256 каждого
  собранного файла и общий `hash` сборки; у записи есть `kind`
  (`page`/`layout`/`markdown`/`module`), `file` (исходник относительно `root`)
  и зеркальный `output`;
- `page.md` + `page.tsx` в одном каталоге — `PageBuildError` с обоими путями,
  проверка идёт до очистки `buildDir`;
- esbuild грузится лениво и только при наличии `.ts`/`.tsx`: markdown-only
  проект собирается без esbuild, ошибка установки esbuild остаётся
  actionable;
- `buildDir` очищается перед сборкой.

`route-scan` видит `page.md` как GET-страницу каталога (для конфликт-детекта и
`pages:build`), но markdown не читает `route`/`cache`/`tags` из текста.

### Клиентский граф

ADR 0012, срез 1: модуль с директивой `'use client'` в прологе считается
клиентским и получает отдельный бандл для браузера.

```bash
angarika pages:build              # клиент → public/client
angarika pages:build --no-client  # только серверный граф
```

- директива распознаётся только в прологе: комментарии и `'use server'` до неё
  допустимы, строка внутри кода — нет;
- бандл собирается с `bundle: true`, `format: 'esm'`, `platform: 'browser'`;
  `react`/`react-dom` остаются внешними;
- SSR-копии клиентских модулей собираются в `buildDir/__client`
  (`platform: 'node'`), чтобы proxy отдал осмысленный HTML до гидратации;
- `manifest.client` содержит `clientDir`, `hash` и список модулей
  `{ id, source, output }`; `id` — путь относительно `app/` без расширения, он
  же попадает в разметку как `data-client-module`;
- у записи страницы появляется `client: true`;
- без клиентских модулей граф не создаётся, и `clientDir` не трогается.

### Монтирование клиентских модулей

Серверный `ClientModule` оставляет placeholder, клиентский
`mountClientModules` загружает бандл из `manifest.client` и рендерит его:

```tsx
import { ClientModule } from '@angarika/render';

<ClientModule id="widgets/counter" props={{ start: 3 }} fallback={<span>…</span>} />;
```

```ts
import { mountClientModules } from '@angarika/render/client-modules';

const modules = mountClientModules({
  modules: Object.fromEntries(
    manifest.client.modules.map((module) => [module.id, `/client/${module.output}`]),
  ),
});
await modules.mount();
```

Бандл каждого модуля грузится один раз и кешируется на время жизни
`mountClientModules`: несколько placeholders одного модуля (и повторные
навигации) не делают повторный `import`. Ошибка загрузки не кешируется —
следующая навигация пробует снова.

После клиентской навигации монтирование можно запускать по payload, а не
сканированием DOM:

```ts
const { data } = await response.json();
await modules.mountFrom(data.client.modules);
```

`data.client.modules` приходит из навигационного ответа: `{ id, export?,
props }`, где `props` — тот же тегированный JSON.

- id — `manifest.client.modules[].id`, props сериализуются в JSON;
- бандл — ESM из клиентского графа; `react`/`react-dom` внешние;
- после `angarika:navigate` список placeholders пересканируется;
- автоматический proxy рендерит компонент на сервере, клиент гидрирует его
  через `hydrateRoot`; ручной `ClientModule` без SSR монтирует через
  `createRoot` и заменяет fallback.

Пропсы сериализуются в тегированный JSON: поддерживаются plain object,
массивы, `Date` и **host-элементы** (`<span>…</span>`, `<p>…</p>`) с
вложенными children. Функции, символы, `bigint` и React-компоненты в children
бросают `TypeError` — для компонентов-детей нужен Flight.

Вместо функции можно передать ссылку на server action:

```tsx
import { serverAction } from '@angarika/render';

<ClientModule id="widgets/editor" props={{ onSave: serverAction('save') }} />;
```

Ссылка сериализуется как тег, клиент восстанавливает функцию. Её можно
передать в `<form action={onSave}>`: React 19 вызовет её с `FormData`, клиент
сделает `POST` на текущий путь с полем `$action=save` (multipart,
`same-origin`). Ответ — обычный `Response` server action.

Если `'use client'`-модуль импортируется в страницу/layout **default-импортом**,
серверная сборка сама подменяет его proxy-компонентом с placeholder:

```tsx
// app/page.tsx
import Counter from './widgets/counter';

export default function Page() {
  return <Counter start={3} />;
}
```

Клиентский бандл по-прежнему собирается из настоящего модуля. Named-экспорты
тоже проксируются:

```tsx
import { Counter } from './widgets/counter'; // export function Counter
```

placeholder получает `data-client-export="Counter"`, proxy рендерит SSR-копию
компонента и `data-client-hydrate="1"`; `mountClientModules` выбирает экспорт
и гидрирует разметку. Ограничение: не-компонентные значения из клиентского
модуля тоже проксируются — экспортируйте компоненты.

### Клиентская навигация

Срез 2 ADR 0012: `GET` с заголовком `x-angarika-navigation: 1` возвращает
не документ, а фрагмент для частичного обновления.

```ts
const response = await fetch('/about?tab=settings', {
  headers: { 'x-angarika-navigation': '1' },
});
const { data } = await response.json();
// data.pathname, data.html, data.title
```

- `data.html` — layout-цепочка вокруг страницы без `<!doctype>`; layout
  получает `pathname` и пропсы своего `data()`;
- `data.client` — клиентские placeholders страницы:
  `{ modules: [{ id, export, props }] }`; `props` — тот же тегированный JSON,
  что и в `data-client-props`. `mountClientModules` по нему монтирует
  компоненты после подмены, не полагаясь на сканирование DOM;
- `data.title` — `<title>` собранного документа (или `pathname`, если
  заголовка нет);
- ответ `no-store` и `Vary: x-angarika-navigation`: HTML-ISR кэширует полный
  URL и не отдаёт фрагмент;
- markdown-страницы тоже отдаются фрагментом: их готовый HTML вставляется в
  layout-цепочку, как React-страница;
- запрос с чужим `Origin` игнорируется и получает обычный документ.

`layout.tsx` может экспортировать `data()` — только для навигации: в SSR
layout по-прежнему разметочный.

Клиентский runtime подключается один раз на странице:

```ts
import { mountClientNavigation } from '@angarika/render/client';

mountClientNavigation();
```

Он перехватывает обычные ссылки (`a[href]`), запрашивает фрагмент и
обновляет `body`, `title` и `history`. Поддерживается:

- `data-angarika-nav="false"` — не перехватывать конкретную ссылку;
- модификаторы (Ctrl/Cmd/Shift/Alt), `target`, `download`, внешние URL и
  ссылки на тот же путь игнорируются;
- `prefetch` (по умолчанию) подгружает фрагмент на hover/focus ссылки и
  переиспользует его; кеш ограничен 50 записями и живёт 30 секунд
  (`cacheTtlMs`); `invalidate()` сбрасывает кеш вручную;
- `prefetchViewport` (по умолчанию `false`) дополнительно подгружает ссылки,
  попавшие во viewport (`IntersectionObserver`, запас 200px); после подмены
  страницы наблюдаются новые ссылки;
- `viewTransition` (по умолчанию) оборачивает подмену в
  `document.startViewTransition`, если браузер поддерживает;
- `focus` (по умолчанию `true`) переводит фокус на `main`/`[role="main"]`/`h1`
  (селектор настраивается `focusSelector`), чтобы клавиатура не оставалась на
  старой ссылке; `announce` (по умолчанию `true`) обновляет скрытый
  `aria-live`-регион заголовком страницы;
- `head` из payload обновляет SEO-теги (`meta[name|property]`, `link[rel]` для
  canonical/alternate/prev/next): существующие теги правятся, недостающие
  добавляются; стили, скрипты и иконки не трогаются;
- `interceptForms` (по умолчанию `false`) перехватывает `GET`-формы:
  `action` + `FormData` превращаются в навигацию с query-строкой; POST-формы,
  `target` и `data-angarika-nav="false"` не трогаются;
- события `angarika:navigate-start` / `angarika:navigate-end` и атрибут
  `data-angarika-navigating` на `<html>` — для спиннера и CSS-переходов;
- `popstate` восстанавливает фрагмент и сохранённую позицию скролла;
- `mountClientNavigation()` возвращает `{ navigate, invalidate, destroy }`:
  программная навигация, сброс кеша фрагментов (всего или URL) и остановка;
  при переходе с `#hash` цель скроллится в видимую область;
- после подмены шлётся `angarika:navigate` с `{ pathname, title, client }` —
  по событию монтируйте islands/клиентские модули. В `detail.client.modules`
  приходят placeholders страницы — их можно отдать в
  `mountClientModules().mountFrom(...)`;
- при ошибке или не-JSON ответе — обычная полная навигация.

### RSC payload (experimental)

`createPageHandler({ rsc: true })` добавляет выдачу Flight-payload:

```http
GET /about
x-angarika-rsc: 1
```

- ответ `text/x-component`, `no-store`, `Vary: x-angarika-rsc`;
- рендер идёт в отдельном worker'е с `--conditions react-server`; основной
  процесс остаётся на обычном React (почему — ADR 0012, спайк 2026-12-31);
- worker'ы переиспользуются: до двух простаивающих держатся в пуле, на время
  запроса worker делает `ref`, после ответа — `unref`; таймаут или ошибка
  уничтожают worker. `disposeRscPool()` останавливает пул (тесты/shutdown);
- worker получает собранный модуль страницы, layout-модули, params/query,
  URL и заголовки, вызывает `data()` и отдаёт поток байтами;
- клиентский парсер — `react-server-dom-webpack/client` в клиентском бандле;
- клиентский router — `@angarika/render/rsc-client`:

  ```ts
  import { mountRscNavigation } from '@angarika/render/rsc-client';

  mountRscNavigation({ container: '#app' });
  ```

  Он перехватывает ссылки, запрашивает Flight-поток и рендерит дерево в
  контейнер через `createRoot`. Корневой layout остаётся серверным:
  включите `rscSkipRootLayout: true`, а контейнер (`#app`) разместите внутри
  root layout.

  `'use client'`-модули в RSC-дереве становятся нативными Flight-ссылками
  (`createClientModuleProxy`, сборка `buildDir/__rsc`). Router ставит
  webpack-шим и предзагружает бандлы из карты:

  ```ts
  mountRscNavigation({
    container: '#app',
    clientModules: { 'widgets/counter': '/client/widgets/counter.js' },
  });
  ```

  Начальный HTML RSC-страницы SSR-ит клиентские компоненты и гидрирует их;
  при Flight-навигации они рендерятся на клиенте — это штатное поведение
  клиентского перехода.

  Router кеширует готовые Flight-деревья (50 записей), prefetch'ит по
  hover/focus, отменяет устаревший запрос и возвращает handle:

  ```ts
  const router = mountRscNavigation({ container: '#app' });
  await router.navigate('/account', { replace: true });
  router.destroy();
  ```

  `onStart(url)` и события `angarika:navigate-start` / `angarika:navigate`
  позволяют показать прогресс и обновить внешние виджеты.

## Коллизия страницы и API

Страницы участвуют в конфликт-детекте `route-scan` (включая `page.md`), но
**не** попадают в OpenAPI. Регистрация `app.get('/*', pageHandler)` обязана идти
после API-роутов: `GET /products` выигрывает у `/*`, а `GET /products/9` уходит
странице. Сценарий закреплён тестом в `@angarika/render`.

## Границы текущего среза

- RSC/Flight — экспериментальный opt-in (`rsc: true`); начальный HTML SSR-ит
  клиентские компоненты, Flight-навигация рендерит их на клиенте;
- markdown — только `page.md` без MDX/frontmatter; server actions на
  markdown-страницах недоступны;
- ISR in-memory по умолчанию, дисковый — opt-in через `revalidateDir`;
- layouts — разметка + `data()` для навигации; `loading.tsx` работает через
  `streaming: true`;
- заголовки безопасности остаются в транспорте/`@angarika/core`.

## Проверка

```bash
pnpm --filter @angarika/render test
pnpm --filter @angarika/render typecheck
pnpm verify
```

Тесты покрывают props из `data`, params/query, `validate` → `400`, `404`,
отсутствие сборки → `500`, статус `HttpError`, XSS-экранирование, SSR без
`window`, Cache-Control/public suppression, таймаут `data`, коллизию с API,
fixture-сборку TSX → JS → рендер, порядок root/nested layout, `pathname` в
layout, default shell и `<title>`, markdown → HTML/якоря/title, markdown внутри
layout, конфликт `page.md`+`page.tsx`, ошибку вложенного `<html>`, debug
layout-цепочки, golden-снапшот markdown и watch `.md`/`layout.tsx`.

## Защиты

- `buildDir` не может совпадать с `root`, содержать его или лежать внутри:
  иначе отказ до `rm` (защита исходников).
- `data()` должна вернуть объект props или `undefined`; массив/строка/число/`null`
  → 500 + `onError`, без молчаливой пустой страницы.
- `page.md` + `page.tsx` не перезаписывают друг друга: сборка падает с обоими
  путями.
- Nested `<html>` от layout не даёт «документ в документе»: 500 с сообщением.

## Watch-режим

`angarika pages:build --watch` делает начальную сборку и пересобирает страницы
при изменениях `.ts`/`.tsx`/`.md` в `app/`. Debounce 100 мс, сборки
сериализованы; ошибка сборки печатается в stderr и не убивает watcher.
SIGINT/SIGTERM закрывает watcher и выходит после текущей сборки. `--json` —
JSON lines `{event:'build'|'error'}`. Это только пересборка: без HMR и
браузерного reload.

Fallback: если recursive `watch` недоступен (или падает), включается polling
по mtime/size; это касается и permission denied/ENOENT — режим остаётся
рабочим, но пересборки идут с задержкой.

`title` ищется только в обычном тексте: fenced/indented code-блоки
маскируются, поэтому `# comment` в примере кода не становится `<title>`.
Если `#` нет, handler берёт имя страницы. Страница без layout, вернувшая
`<html>`, отклоняется тем же сообщением, что и вложенный layout.

`title` — первый `#` **верхнего уровня**: заголовок внутри blockquote
(`> # ...`) title не задаёт.

При root layout `<title>`/`og:title` — ответственность layout: markdown-title
из модуля доступен только default shell (без root layout). Docs-site использует
курируемую карту навигации; это осознанный компромисс до появления title в
`PageLayoutProps`.

## Подсветка кода

Code fence с языком (`bash`, `typescript`, `json`, `diff`, `html`, `css`,
`yaml`, `dockerfile`, `http`, `sql`) подсвечивается на этапе сборки через
`highlight.js`; runtime не меняется. Выход: `<pre><code class="hljs
language-bash">…` со span-классами `hljs-*`. Неизвестный язык — обычный
экранированный `<pre><code class="language-x">` без `highlight.js`.
Экранирование одно: `hljs.highlight()` уже экранирует; повторно не экранируем.
Тема — CSS потребителя (docs-site использует свои `--hljs-*` и
`prefers-color-scheme`), inline code не подсвечивается, `title` из fence
по-прежнему не берётся.

Watch сохраняет `buildDir` (`clean: false`), чтобы не стирать
`search-index.json`; сам индекс при watch не пересобирается — запустите
`search:index` или перезапустите `dev`/`build`.
