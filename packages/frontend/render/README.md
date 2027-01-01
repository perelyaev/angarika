# @angarika/render

Server-side React rendering for Angarika pages: `app/**/page.tsx` and
`app/**/page.md` → HTML on every request, wrapped in optional `layout.tsx`
chains. HTML can stream with `loading.tsx`, pages can ship `'use client'`
bundles, and an experimental Flight/RSC path exists.

- **Peer-only React**: `react` and `react-dom` (`>=19 <20`) are peers; the
  backend never depends on them.
- **Only `@angarika/core` and `marked` in `dependencies`**: `HttpError` and
  request types are shared, `marked` renders markdown at build time only.
- **Build is separate**: the runtime imports compiled ESM from
  `.angarika/pages`, never TSX or markdown. `build-pages` uses esbuild as an
  optional peer.
- **Server actions**: pages can export `actions`; plain POST forms work without
  a client bundle or RSC.
- **Client navigation**: `@angarika/render/client` swaps page fragments on
  same-origin links; no full reload, no React runtime.
- **RSC payload (experimental)**: `createPageHandler({ rsc: true })` returns a
  Flight stream from an isolated `react-server` worker.
- **RSC navigation (experimental)**: `@angarika/render/rsc-client` renders
  Flight into a container with `rscSkipRootLayout`.
- **Client modules**: automatic proxies SSR the component and
  `mountClientModules` hydrates it from the `'use client'` bundle.
- **Rich props**: host-element children, `Date`, arrays and plain objects are
  serialized across the boundary; functions and component children throw.
- **Server action refs**: `serverAction('save')` crosses the boundary as a
  tagged ref and becomes a `POST $action` function on the client.
- **Automatic boundary**: default and named imports of `'use client'` modules
  are replaced at server build time: SSR proxy for HTML, client reference for
  the experimental RSC build.

## Install

```bash
npm i @angarika/render react react-dom
npm i -D esbuild   # only for `pages:build`
```

## Page module

```tsx
// app/products/[id]/page.tsx
import type { PageDataContext } from '@angarika/render';

export default function Page({ product }: { product: { name: string } }) {
  return <h1>{product.name}</h1>;
}

export async function data(ctx: PageDataContext) {
  return { product: await loadProduct(ctx.params.id) };
}

export const cache = 'force-cache';
```

- `default` — React component;
- `data(ctx)` — returns props for the component; `ctx` has `params`, `query`,
  `headers`, `request` and `signal`;
- `validate` — Standard Schema for raw `params`/`query`; invalid input → `400`;
- `cache` — only `no-store` (default) or `force-cache`.

`query` is `Record<string, string | string[]>`: repeated keys become arrays,
single keys stay strings. `validate` sees these raw values before transforms.

## Layouts

```tsx
// app/layout.tsx — root: owns the document
export default function RootLayout({ children, pathname }) {
  return (
    <html lang="ru">
      <head>
        <title>Docs</title>
      </head>
      <body>
        <nav data-current={pathname} />
        {children}
      </body>
    </html>
  );
}

// app/docs/layout.tsx — nested: a fragment inside the root
export default function DocsLayout({ children }) {
  return <section className="docs">{children}</section>;
}
```

- `layout.tsx` applies to its directory and everything below it;
- the chain is root → … → closest to the page, wrapped with `createElement`;
- props are `{ children, pathname }`; `pathname` is the actual request path for
  active navigation, and layouts have no `data`/`validate`;
- a `page.tsx`/`page.md` renders a fragment: the **root** layout owns
  `<!doctype html>`, `<html>`, `<head>` and `<body>` (the handler prepends
  `<!doctype html>` when React output starts with `<html>`);
- no root layout → the handler wraps the output in a minimal default shell with
  `<title>` from the markdown title or the page name (HTML-escaped);
- a layout that emits `<html>` inside the wrapper is a 500 with an actionable
  message instead of a broken document.

```ts
createPageHandler({
  // ...
  debug: (info) => log.debug(info.layouts, info.page), // root → leaf order
});
```

`debug` receives `{ pathname, page, markdown, title?, layouts }`; `layouts` are
module paths relative to `buildDir` (`['layout.js', 'docs/layout.js']`).

## Markdown pages

```md
<!-- app/docs/getting-started/page.md -->

# Getting started

Content with [links](/docs), lists, tables and fenced code.
```

- `page.md` is a page on par with `page.tsx`; the build turns it into a
  `page.js` module exporting `{ html, title? }`;
- `html` is rendered through `dangerouslySetInnerHTML` **inside the layout
  chain**; React escaping does not apply to markdown content;
- headings get slugified `id` attributes at build time (`# Getting started` →
  `<h1 id="getting-started">`); duplicates get `-1`, `-2`;
- `title` is the plain text of the first `#`; when absent, the default shell
  falls back to the page name;
- markdown is trusted repository content: raw HTML passes through. A sanitizer
  for user-generated content is a separate ticket;
- `page.md` and `page.tsx` in the same directory is a build error with both
  paths — not “last one wins”;
- no MDX, no frontmatter schema; code highlighting is plain `<pre><code>`.

## Handler

```ts
import { createPageHandler, createReactRenderer } from '@angarika/render';
import type { PageRoute } from '@angarika/render';

const pages: PageRoute[] = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/docs', file: 'app/docs/page.md' },
  { route: '/products/:id', file: 'app/products/[id]/page.tsx' },
];

const pageHandler = createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
  renderer: createReactRenderer(), // optional; default implementation
  notFound: { route: '/404', file: 'app/404/page.tsx' }, // optional custom 404
  onError: (error, page) => log.error(error, page.file),
  debug: (info) => log.debug(info.layouts),
  dataTimeoutMs: 10_000,
  cacheMaxAge: 60,
});

app.get('/*', pageHandler); // after API routes
```

The handler accepts either a `Request` or a ctx-like object with a `request`
field, so it works both standalone and as a core route handler.

Responses:

| Case                               | Status     | Body / headers                        |
| ---------------------------------- | ---------- | ------------------------------------- |
| Page in IR, build present          | `200`      | `text/html; charset=utf-8`            |
| No page in IR, `notFound` set      | `404`      | custom HTML in its layout, `no-store` |
| No page in IR, no `notFound`       | `404`      | text                                  |
| Build file/import missing          | `500`      | hint «запустите сборку страниц»       |
| `layout` emits `<html>` in wrapper | `500`      | actionable message, no stack          |
| `HttpError` from `data`            | its status | message, no stack                     |
| `validate` rejects                 | `400`      | JSON `validation_error`, no internals |
| `data` timeout                     | `500`      | generic text; signal aborted          |

`cache: 'force-cache'` sets `Cache-Control: public, max-age=<cacheMaxAge>`, but
never for requests with `Cookie` or `Authorization` (then
`private, no-store`). Default is `no-store`. There is no server-side page cache.

`dataTimeoutMs` aborts only `data()`. Synchronous React rendering cannot be
interrupted: a CPU-bound component blocks the event loop. This is an explicit
MVP boundary.

## Static generation

`renderStaticPages` renders IR pages (from `@angarika/approuter`) to HTML
without an HTTP server; `writeStaticPages` writes `/about` to
`about/index.html`.

```ts
import { renderStaticPages, writeStaticPages } from '@angarika/render';

const results = await renderStaticPages({
  root: './src/app',
  buildDir: './.angarika/pages',
  pages: [{ path: '/about', file: 'about/page.tsx' }],
});
await writeStaticPages(results, './dist');
```

Dynamic routes (`:id`, `*`) expand through `generateStaticParams`; without it
they are skipped (`onSkip`) or fail in `strict` mode.

## Build

```bash
angarika pages:build                 # app → .angarika/pages
angarika pages:build --root app --build-dir .angarika/pages
```

Or from code:

```ts
import { buildPages } from '@angarika/render/build-pages';

const manifest = await buildPages({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
});
```

Build rules:

- all `.ts`/`.tsx` under `app/` compile to mirrored `.js`; `[id]` stays in the
  path (`app/products/[id]/page.tsx` → `.angarika/pages/products/[id]/page.js`);
- `page.md` is rendered by `marked` into a mirrored `.js` exporting
  `{ html, title? }` — no JSX and no React import in that module;
- `jsx: automatic` is forced, so `import React` is not required;
- `manifest.json` contains the format version, generator version, a SHA-256 per
  compiled file and a combined build hash; entries carry `kind`
  (`page`/`layout`/`markdown`/`module`), `file` (source relative to `root`) and
  mirrored `output`;
- `page.md` + `page.tsx` in one directory fails the build with both paths;
- esbuild is loaded lazily and only for TS/TSX. A markdown-only `app/` builds
  without esbuild — the runtime entry never imports either build dependency.

## Boundaries

ISR is opt-in: `export const revalidate = 60` caches the HTML in memory and
serves stale-while-revalidate; `Cookie`/`Authorization` bypass it.
`revalidateDir` persists the cache to disk and hydrates it on handler start.
`tags` + `revalidateTag`/`revalidatePath` invalidate ISR entries and disk files.
`error.tsx` is supported as a nearest error boundary; `loading.tsx` works with
`streaming: true`. Client modules hydrate through `mountClientModules`, client
navigation swaps fragments, server actions are reachable from client
components via `serverAction()`, and RSC/Flight is available as an opt-in
experimental path.
A root `not-found.tsx` renders unknown paths with status 404; `notFound`
option wins when set.
Pages may export `metadata`/`generateMetadata`; the result is passed to layouts
as `metadata` and used by the default shell (`<title>`, description).
Layouts may export `metadata` as defaults; page metadata overrides them.
`streaming: true` enables React 19 Streaming SSR with the nearest
`loading.tsx` as fallback (always `no-store`, no ISR). Initial HTML for RSC
pages SSRs client components (and hydrates them); Flight navigations render
those components on the client.
`notFound()` and `redirect(location, status?)` from `@angarika/render` provide
404/3xx control flow from `data()` or render.
Layouts are markup-only chains. One React render per request; data caching is
`data()`'s responsibility.

Security headers remain the transport's job (`@angarika/core` / Node adapter).

## `src/app` runtime

```ts
import { scanApp } from '@angarika/approuter';
import { mountAppRouter } from '@angarika/render';

const { routes } = await scanApp('src/app');
await mountAppRouter({ app, root: 'src/app', buildDir: '.angarika/pages', routes });
```

`route.ts` exports HTTP methods as `(request: RequestLike, ctx: Context) =>
Response|unknown`. `RequestLike` has `text()`/`arrayBuffer()`/`headers` but no
`json()`; use `ctx.body()` or `JSON.parse(await request.text())`. Pages are
mounted as one catch-all after API routes. Run `angarika pages:build` first.
`middleware.ts` at the root is mounted before routes (`middleware: false`
disables it). It must live inside `src/app`; the return value is ignored —
call `await next()` (otherwise 204), throw `HttpError`, or set response headers.
`sitemap.ts` and `robots.ts` are mounted as `/sitemap.xml` and `/robots.txt`.
