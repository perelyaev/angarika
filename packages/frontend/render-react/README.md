# @angarika/render-react

Server-side React rendering for Angarika pages: `app/**/page.tsx` → HTML on
every request. No hydration, no client bundle, no streaming — the MVP is a
single `renderToString` per request.

- **Peer-only React**: `react` and `react-dom` (`>=18.2 <20`) are peers; the
  backend never depends on them.
- **Only `@angarika/core` in `dependencies`**: `HttpError` and request types are
  shared, `@angarika/node` is not involved.
- **Build is separate**: the runtime imports compiled ESM from
  `.angarika/pages`, never TSX. `build-pages` uses esbuild as an optional peer.

## Install

```bash
npm i @angarika/render-react react react-dom
npm i -D esbuild   # only for `pages:build`
```

## Page module

```tsx
// app/products/[id]/page.tsx
import type { PageDataContext } from '@angarika/render-react';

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

## Handler

```ts
import { createPageHandler } from '@angarika/render-react';
import { renderToString } from 'react-dom/server';
import type { PageRoute } from '@angarika/render-react';

const pages: PageRoute[] = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/products/:id', file: 'app/products/[id]/page.tsx' },
];

const pageHandler = createPageHandler({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
  render: renderToString, // optional; useful in tests
  onError: (error, page) => log.error(error, page.file),
  dataTimeoutMs: 10_000,
  cacheMaxAge: 60,
});

app.get('/*', pageHandler); // after API routes
```

The handler accepts either a `Request` or a ctx-like object with a `request`
field, so it works both standalone and as a core route handler.

Responses:

| Case                      | Status     | Body / headers                        |
| ------------------------- | ---------- | ------------------------------------- |
| Page in IR, build present | `200`      | `text/html; charset=utf-8`            |
| No page in IR             | `404`      | text                                  |
| Build file/import missing | `500`      | hint «запустите сборку страниц»       |
| `HttpError` from `data`   | its status | message, no stack                     |
| `validate` rejects        | `400`      | JSON `validation_error`, no internals |
| `data` timeout            | `500`      | generic text; signal aborted          |

`cache: 'force-cache'` sets `Cache-Control: public, max-age=<cacheMaxAge>`, but
never for requests with `Cookie` or `Authorization` (then
`private, no-store`). Default is `no-store`. There is no server-side page cache.

`dataTimeoutMs` aborts only `data()`. Synchronous React rendering cannot be
interrupted: a CPU-bound component blocks the event loop. This is an explicit
MVP boundary.

## Build

```bash
angarika pages:build                 # app → .angarika/pages
angarika pages:build --root app --build-dir .angarika/pages
```

Or from code:

```ts
import { buildPages } from '@angarika/render-react/build-pages';

const manifest = await buildPages({
  root: './app',
  buildDir: './.angarika/pages',
  pages,
});
```

Build rules:

- all `.ts`/`.tsx` under `app/` compile to mirrored `.js`; `[id]` stays in the
  path (`app/products/[id]/page.tsx` → `.angarika/pages/products/[id]/page.js`);
- `jsx: automatic` is forced, so `import React` is not required;
- `manifest.json` contains the format version, generator version, a SHA-256
  per file and a combined build hash;
- esbuild is loaded lazily. If it is not installed, the error explicitly says
  to install esbuild — the runtime entry never imports it.

## Boundaries

No hydration/client bundle, no streaming/Suspense, no `generateStaticParams`,
ISR/revalidate, nested layouts, RSC or Server Actions. One React render per
request; data caching is `data()`'s responsibility.

Security headers remain the transport's job (`@angarika/cors` / Node adapter).
