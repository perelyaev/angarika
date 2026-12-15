# React и страницы

`@angarika/render-react` рендерит `app/` в HTML на сервере: SSR без
гидратации, клиентского бандла и streaming. React и React DOM — peer-
зависимости (`>=18.2 <20`), backend их не тянет.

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

export const cache = 'no-store'; // или 'force-cache'
```

`data(ctx)` возвращает **props**, не ReactNode; контекст: `params`, `query`,
`headers`, `request`, `signal`. `validate` — Standard Schema для `params`/`query`
( query может быть `string | string[]`), ошибка — `400` без внутренностей.
Ответы: `200` HTML, `404` — нет страницы, `500` — ошибка сборки/рендера.

`cache: 'force-cache'` — только `Cache-Control`; серверного кэша страниц нет.
`no-store` — дефолт. `dataTimeoutMs` ограничивает `data`; синхронный React-
рендер не прерывается.

## Layouts

```text
app/layout.tsx                      # корневой: документ и навигация
app/docs/layout.tsx                 # вложенный: sidebar/breadcrumb
app/docs/getting-started/page.tsx   # фрагмент страницы
```

- цепочка root → … → ближайший к странице, обёртка через `createElement`;
- props layout — `{ children, pathname }`; `pathname` для активной навигации;
- корневой layout владеет `<html>`, `<head>`, `<body>`; doctype добавляет
  handler;
- без корневого layout handler оборачивает вывод в minimal shell с `<title>`;
- вложенный `<html>` — `500` с понятным сообщением, а не «документ в документе»;
- `title`/`og:title` при root layout — ответственность layout; markdown-title
  доступен только default shell.

## Markdown-страницы

```text
app/docs/getting-started/page.md
```

`page.md` — полноценная страница: build превращает её в модуль
`{ html, title? }`, заголовки получают slugify-`id`, handler рендерит HTML
внутрь layout через `dangerouslySetInnerHTML`. Поддержаны заголовки, списки,
code fence с подсветкой, ссылки, таблицы и сырой HTML (контент доверенный).
Inline code остаётся текстом, `<pre>` в поисковый индекс не входит.

`page.md` и `page.tsx` в одном каталоге — ошибка сборки с обоими путями.
Кастомная 404 — `createPageHandler({ notFound: { route: '/404', file:
'app/404/page.tsx' } })`: страница рендерится в layout с status 404.

## Клиентские хуки

`@angarika/react` — отдельный пакет для **клиентских островов**, не часть
SSR-рендера. Сам по себе `render-react` гидратацию не делает: если нужны хуки,
клиентский бандл и hydration — ответственность приложения.

```tsx
import { AngarikaProvider, useAngarika, useQuery } from '@angarika/react';

function Users() {
  const client = useAngarika();
  const { data, error, isLoading, refetch } = useQuery(
    (signal) => client.getUsers(undefined, { signal }),
    { initialData: [] },
  );

  if (isLoading) return <p>Загрузка…</p>;
  if (error) return <button onClick={refetch}>Повторить</button>;
  return (
    <ul>
      {data?.map((user) => (
        <li key={user.id}>{user.name}</li>
      ))}
    </ul>
  );
}

export function App({ client }) {
  return (
    <AngarikaProvider client={client}>
      <Users />
    </AngarikaProvider>
  );
}
```

`useAngarika<TClient>()` читает клиента из контекста и бросает вне провайдера.

- `useQuery(fetcher, { enabled, deps, initialData, onSuccess, onError })` →
  `{ data, error, isLoading, refetch }`; fetcher получает `AbortSignal`;
- `useMutation(mutator)` → `{ mutate, data, error, isPending, reset }`;
- `useSubscription(connector, { enabled, deps, ... })` → WS, ручной
  `reconnect`, без backoff;
- на сервере эффекты не выполняются: SSR рендерит `initialData`,
  `useSubscription` не подключается;
- ограничения MVP: нет кэша/дедупликации/retry/polling, нет Suspense.
