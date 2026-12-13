# React и страницы

`@angarika/render-react` рендерит страницы из `app/` в HTML на сервере: SSR без
гидратации, клиентского бандла и streaming. React и React DOM — peer-
зависимости: backend не тянет UI-рантайм.

## Серверные страницы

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

`data(ctx)` возвращает props: `params`, `query`, `headers`, `request` и
`signal`. `validate` — Standard Schema для `params`/`query`, невалидный вход
даёт `400` без внутренностей. Ответы: `200` HTML, `404` — нет страницы,
`500` с подсказкой — нет сборки.

## Layouts

```text
app/layout.tsx                      # корневой: документ и навигация
app/docs/layout.tsx                 # вложенный: sidebar/breadcrumb
app/docs/getting-started/page.tsx   # фрагмент страницы
```

- цепочка root → … → ближайший к странице, обёртка через `createElement`;
- props layout — `{ children, pathname }`: `pathname` для активной навигации;
- корневой layout владеет `<html>`, `<head>`, `<body>`; doctype добавляет
  handler;
- без корневого layout handler оборачивает вывод в minimal shell с `<title>`;
- вложенный `<html>` — `500` с понятным сообщением, а не «документ в документе».

## Markdown-страницы

```text
app/docs/getting-started/page.md
```

`page.md` — полноценная страница: build превращает её в модуль
`{ html, title? }`, заголовки получают slugify-`id`, а handler рендерит HTML
внутрь layout через `dangerouslySetInnerHTML`. Поддержаны заголовки, списки,
code fence, ссылки, таблицы и сырой HTML (контент доверенный).

`page.md` и `page.tsx` в одном каталоге — ошибка сборки с обоими путями.
Кастомная 404 — `createPageHandler({ notFound: { route: '/404', file:
'app/404/page.tsx' } })`: страница рендерится в layout с status 404.

## Клиентские хуки

`@angarika/react` — отдельный пакет для клиентских островов: `Provider`,
`useQuery`, `useMutation`, `useSubscription` с `AbortSignal`. На сервере эффекты
не выполняются: SSR-рендер детерминирован и работает на `initialData`.
