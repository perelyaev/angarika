# Frontend-адаптеры: React и Vue

Статус: MVP реализован в монорепе, пакеты **не опубликованы**. Документ
фиксирует контракт адаптеров до первого релиза: отмена запросов, SSR и
границы ответственности между бэкендом и фронтендом.

## Зачем это

`@angarika/client-generator` уже отдаёт самодостаточный типизированный клиент
из IR (`client.ts`, `types.ts`, `errors.ts`, `ws.ts`). Адаптеры добавляют к нему
тонкий UI-слой: провайдер клиента и два примитива работы с запросами —
`useQuery` и `useMutation`. Никакого собственного кэша и «магического»
состояния: только отмена, актуальность ответа и совместимость с SSR.

Правила, которые не меняются:

- **Бэкенд не зависит от UI.** `react`/`vue` не появляются ни в одном
  `packages/backend/*` и ни в `package.json` приложения-бэкенда; фронтенд —
  отдельный пакет `web/`.
- **Ноль runtime-зависимостей, кроме peer.** У `@angarika/react` peer
  `react >=18.2 <20`, у `@angarika/vue` peer `vue >=3.4 <4`; поля
  `dependencies` у пакетов нет.
- **Отмена — часть контракта, а не опция.** Фетчеры и мутаторы получают
  `AbortSignal` из адаптера и обязаны прокинуть его в клиент.

## Пакеты

| Пакет             | Peer               | Экспорт                                                                             |
| ----------------- | ------------------ | ----------------------------------------------------------------------------------- |
| `@angarika/react` | `react >=18.2 <20` | `AngarikaProvider`, `useAngarika`, `useQuery`, `useMutation`                        |
| `@angarika/vue`   | `vue >=3.4 <4`     | `createAngarikaPlugin`, `provideAngarika`, `useAngarika`, `useQuery`, `useMutation` |

## Отмена в сгенерированном клиенте

Это предусловие адаптеров (P0): каждый метод клиента принимает опции вызова
последним аргументом, а `FetchLike` пробрасывает `signal` в `fetch`:

```ts
// client.ts, сгенерирован из IR
export interface RequestOptions {
  signal?: AbortSignal;
}

getUsers(query?: GetUsersQuery, requestOptions?: RequestOptions): Promise<GetUsersResponse>;
```

```ts
import { createClient } from './api/generated/client.js';

const client = createClient({ baseUrl: '/api' });

const controller = new AbortController();
await client.getUsers(undefined, { signal: controller.signal });
```

`createClient({ signal })` задаёт сигнал по умолчанию, `RequestOptions.signal`
конкретного вызова его перекрывает. Так `useQuery`/`useMutation` отменяют
именно свой запрос, не ломая остальные.

## React

```bash
npm i @angarika/react react react-dom
```

```tsx
import { AngarikaProvider, useQuery } from '@angarika/react';
import { client } from './api/client.js';

function Users() {
  const { data, error, isLoading, refetch } = useQuery(
    (signal) => client.getUsers(undefined, { signal }),
    { initialData: [], deps: [] },
  );

  if (isLoading) return <p>Loading…</p>;
  if (error) return <button onClick={refetch}>Retry</button>;
  return (
    <ul>
      {data?.map((user) => (
        <li key={user.id}>{user.name}</li>
      ))}
    </ul>
  );
}

export function App() {
  return (
    <AngarikaProvider client={client}>
      <Users />
    </AngarikaProvider>
  );
}
```

`useQuery(fetcher, { enabled, deps, initialData, onSuccess, onError })`
возвращает `{ data, error, isLoading, refetch }`:

- `enabled: false` — запрос не запускается; `isLoading` выключается.
- `deps` — значения, при изменении которых запрос перезапускается (как
  зависимости `useEffect`); длина массива должна быть стабильной.
- `initialData` — данные для первого рендера и SSR; `isLoading` при этом
  `false` (семантика TanStack: `isLoading` = «данных ещё нет, запрос идёт»).
- `refetch()` запускает новый запрос и абортит предыдущий.

Отмена: предыдущий `AbortController` абортится при unmount, смене `deps` и
`refetch`; ответ устаревшего запроса игнорируется, даже если фетчер проигнорировал
signal. StrictMode-safe: двойной запуск эффекта не оставляет `AbortError` в
состоянии и не перетирает актуальный результат.

`useMutation(mutator)` (`mutator(vars, signal)`) возвращает
`{ mutate, data, error, isPending, reset }`: новый `mutate` абортит предыдущий,
unmount абортит активный, `reset()` очищает состояние и абортит. `mutate`
резолвится данными или `undefined`; ошибка остаётся в `error`.

## Vue

```bash
npm i @angarika/vue vue
```

```ts
// main.ts
import { createApp } from 'vue';
import { createAngarikaPlugin } from '@angarika/vue';
import { client } from './api/client';
import App from './App.vue';

createApp(App).use(createAngarikaPlugin(client)).mount('#app');
```

`provideAngarika(client)` делает то же из `setup()`, `useAngarika()` инжектит
клиента. `useQuery` возвращает refs `{ data, error, isLoading, refetch }`;
`deps` — это watch-источники (`ref`/геттеры), а не «сырые» значения: так
изменение реактивного id перезапускает запрос. `onScopeDispose` (unmount)
абортит запрос. `useMutation` повторяет контракт React-версии, но на refs.

SSR: watch-эффекты на сервере не запускаются, поэтому первый HTML содержит
`initialData`; на клиенте гидратируйте с тем же `initialData`.

## `angarika add render react|vue`

Команда добавляет фронтенд в существующий backend-проект, не меняя
`package.json` бэкенда:

```bash
angarika add render react
angarika add render vue
angarika add render react --dry-run
angarika add render vue --force
angarika add render react --json
```

Создаётся отдельный npm-пакет `web/`:

```text
web/
  package.json        # @angarika/react|vue + react|vue + vite (+ plugin)
  vite.config.ts      # dev-proxy /api → http://127.0.0.1:3000, rewrite префикса
  index.html
  tsconfig.json
  README.md
  src/main.tsx|ts
  src/App.tsx|App.vue
  src/api/client.ts   # плейсхолдер клиента (request + AbortSignal)
```

Почему так:

- `web/` — самостоятельный пакет: `cd web && npm install && npm run dev`.
  Прокси `/api/*` снимает CORS в разработке, браузер видит один origin.
- Бэкенд остаётся независимым: ни `react`, ни `vue` не попадают в его
  `package.json`; проверка — `npm ls react vue` в каталоге бэкенда пустой.
- `src/api/client.ts` — временная замена сгенерированному клиенту: уже
  принимает `AbortSignal`, поэтому `useQuery` работает без изменений, когда
  вы положите настоящий `client.ts` из `@angarika/client-generator`.
- `--force` перезаписывает `web/` и удаляет entry-файлы другого framework'а
  (`App.tsx`/`main.tsx` vs `App.vue`/`main.ts`), чтобы в `web/` не осталось
  двух точек входа. Другие файлы пользователя не удаляются.
- `--no-input` и `--yes` принимаются глобально; интерактивных вопросов у
  команды нет — framework задаётся позиционно.

Ограничение MVP: `add render` не создаёт workspace-конфигурацию и не ставит
зависимости — это отдельный `npm install` в `web/`. `--dir`/другие цели
`add` появятся позже.

## SSR

React:

```tsx
import { renderToString } from 'react-dom/server';

const html = renderToString(
  <AngarikaProvider client={client}>
    <Users />
  </AngarikaProvider>,
);
```

Vue:

```ts
import { createSSRApp } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { createAngarikaPlugin } from '@angarika/vue';

const app = createSSRApp(App);
app.use(createAngarikaPlugin(client));
const html = await renderToString(app);
```

Сервер не выполняет эффекты/`watch`, поэтому SSR-рендер детерминирован:
`useQuery` отдаёт `initialData`, а не «пустое» состояние. Префетча данных на
сервере, гидратации кэша и стриминга в MVP нет — это отдельные задачи.

## Ограничения MVP

- Нет кэша, дедупликации, ретраев, polling и refetch по фокусу окна.
- Нет `Suspense`, `useInfiniteQuery`, оптимистичных обновлений и devtools.
- `onSuccess`/`onError` — уведомления, а не часть идентичности запроса;
  в Vue `fetcher` и колбэки захватываются один раз в `setup()` (читайте
  реактивное состояние через refs/геттеры).
- Нет файлового роутинга/страниц: см. `adr-routing.md`, это следующий слой.
- Пакеты не опубликованы; `PUBLISH_ORDER` в `scripts/release.mjs` ставит
  `@angarika/react` и `@angarika/vue` сразу после клиент-генератора.

## Проверка на проде

Адаптеры — клиентский слой, поэтому проверяются на реальном приложении:

1. `angarika add render react|vue` в проекте, `cd web && npm install && npm run
dev`; Vite-прокси отдаёт `/api` с бэкенда без CORS.
2. Отмена: уйти со страницы/сменить `deps` во время запроса — в Network виден
   `canceled`, в состоянии нет ошибки и «мигания» данных.
3. SSR: HTML первого ответа содержит `initialData` (значения из него видны в
   `view-source`), гидратация не даёт hydration mismatch.
4. Независимость: `npm ls react vue` в каталоге бэкенда — пусто; `web/` —
   единственный пакет, где живут UI-зависимости.

## Проверка

```bash
pnpm --filter @angarika/react test
pnpm --filter @angarika/vue test
pnpm --filter @angarika/client-generator test
pnpm verify
```

Тесты адаптеров идут на vitest + jsdom: `@testing-library/react` для React и
`@vue/test-utils` для Vue, SSR-рендер проверяется `renderToString`
(`react-dom/server` и `@vue/server-renderer`). Побайтовый гейт
`demo/gate.test.ts` перегенерирует клиент демо из текущего IR и проверяет,
что `RequestOptions`/`signal` не «протухли».
