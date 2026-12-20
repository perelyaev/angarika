# Frontend-адаптеры: React и Vue

Статус: `@angarika/react` и `@angarika/vue` опубликованы в линии 2.x (2.1.0);
пакеты peer-only и не тянут React/Vue в бэкенд. Документ фиксирует контракт
адаптеров: отмена запросов, SSR и границы ответственности между бэкендом и
фронтендом.

## Зачем это

`@angarika/client` уже отдаёт самодостаточный типизированный клиент
из IR (`client.ts`, `types.ts`, `errors.ts`, `ws.ts`). Адаптеры добавляют к нему
тонкий UI-слой: провайдер клиента и три примитива — `useQuery`, `useMutation`
и `useSubscription` (WS-подписки поверх сгенерированного `ws.ts`). Никакого
собственного кэша и «магического» состояния: только отмена, актуальность
ответа, закрытие сокета и совместимость с SSR.

Правила, которые не меняются:

- **Бэкенд не зависит от UI.** `react`/`vue` не появляются ни в одном
  `packages/backend/*` и ни в `package.json` приложения-бэкенда; фронтенд —
  отдельный пакет `web/`.
- **Ноль runtime-зависимостей, кроме peer.** У `@angarika/react` peer
  `react >=18.2 <20`, у `@angarika/vue` peer `vue >=3.4 <4`; поля
  `dependencies` у пакетов нет.
- **Отмена — часть контракта, а не опция.** Фетчеры и мутаторы получают
  `AbortSignal` из адаптера и обязаны прокинуть его в клиент.
- **Жизненный цикл сокета — на адаптере.** `useSubscription` открывает
  соединение после mount, закрывает его при unmount/смене deps/ручном
  reconnect и не подключается на сервере.

## Пакеты

| Пакет             | Peer               | Экспорт                                                                                                |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------------------------ |
| `@angarika/react` | `react >=18.2 <20` | `AngarikaProvider`, `useAngarika`, `useQuery`, `useMutation`, `useSubscription`                        |
| `@angarika/vue`   | `vue >=3.4 <4`     | `createAngarikaPlugin`, `provideAngarika`, `useAngarika`, `useQuery`, `useMutation`, `useSubscription` |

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

## WebSocket-подписки

Для WS-маршрутов `generateClient` кладёт в `ws.ts` функцию на маршрут:

```ts
// ws.ts, сгенерирован из IR
export function connectWsChat(
  url: string,
  factory: (url: string) => WebSocketLike,
  handlers: {
    onMessage: (message: WsChatOutbound) => void;
    onClose?: (code: number, reason: string) => void;
  },
): { send: (message: WsChatInbound) => void; close: (code?: number, reason?: string) => void };
```

Адаптер не меняет этот контракт: `useSubscription` принимает
`SubscriptionConnector` — обвязку, которая передаёт handlers в сгенерированный
`connect<Name>` и возвращает `{ send, close }`. Типовой коннектор:

```ts
import { connectWsChat, type ChatInbound, type ChatOutbound } from './api/generated/ws.js';
import type { SubscriptionConnector } from '@angarika/react'; // или @angarika/vue

const chatConnector: SubscriptionConnector<ChatOutbound, ChatInbound> = (handlers) =>
  connectWsChat('/ws/chat', (url) => new WebSocket(url), handlers);
```

API одинаковый в обеих библиотеках (в Vue `data`/`error`/`isConnected` — refs):

```ts
const { data, error, isConnected, send, close, reconnect } = useSubscription(chatConnector, {
  deps: [roomId],
  onMessage,
  onError,
  onClose,
});
```

- `data` — последнее сообщение (не история); сбрасывается при переподключении.
- `error` — только ошибка создания соединения (исключение коннектора), не
  ошибка отдельного сообщения.
- `isConnected` — соединение открыто и ещё не закрыто.
- `send(message)` — отправка через сгенерированный клиент; no-op без соединения.
- `close(code?, reason?)` — ручное закрытие; `reconnect()` — пересоздать
  соединение (без автоматического backoff).

Жизненный цикл:

- **React**: connect в `useEffect` после mount; cleanup закрывает сокет при
  unmount, смене `deps`, `reconnect()` и в StrictMode (дубль эффекта
  закрывается, его поздние сообщения игнорируются). На сервере эффекты не
  выполняются — `isConnected` в SSR всегда `false`.
- **Vue**: connect в `onMounted`, закрытие в `onScopeDispose`, пересоздание по
  `watch` (enabled, `attempt` от `reconnect`, `deps`). На сервере
  `onMounted`/watch не срабатывают, сокет не открывается.

Сгенерированный клиент остаётся единственным местом, где парсится JSON и
типизируются сообщения: адаптер получает уже распарсенное сообщение и только
хранит последнее.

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

`useSubscription` для WS-маршрутов описан в разделе «WebSocket-подписки»:
коннектор оборачивает сгенерированный `connect<Name>`, а хук закрывает сокет
при unmount/смене deps/reconnect.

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
`useSubscription` возвращает refs `{ data, error, isConnected }` и функции
`send`/`close`/`reconnect`; сокет живёт от `onMounted` до `onScopeDispose`.

SSR: watch-эффекты на сервере не запускаются, поэтому первый HTML содержит
`initialData`; на клиенте гидратируйте с тем же `initialData`. Подписка в SSR
не открывается: `onMounted`/watch не срабатывают, `isConnected` = `false`.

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
  вы положите настоящий `client.ts` из `@angarika/client`.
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

## Серверный рендер страниц

Отдельный слой `@angarika/render` рендерит `app/**/page.tsx` и
markdown-страницы `page.md` в HTML на запрос: `data()` загружает props,
`renderToString` отдаёт разметку, `layout.tsx` (root → вложенные) добавляет
навигацию и документ, `app.get('/*')` подключается после API-роутов.
Клиентский бандл и гидратация не создаются. Контракт, кэш, layout-цепочка и
сборка — в [`docs/page-render.md`](page-render.md).

## Ограничения MVP

- Нет кэша, дедупликации, ретраев, polling и refetch по фокусу окна.
- Нет `Suspense`, `useInfiniteQuery`, оптимистичных обновлений и devtools.
- Нет автоматического reconnect/backoff и истории сообщений: только последнее
  сообщение в `data` и ручной `reconnect()`; `error` относится к созданию
  соединения, а не к отдельному сообщению.
- `onSuccess`/`onError` — уведомления, а не часть идентичности запроса;
  в Vue `fetcher` и колбэки захватываются один раз в `setup()` (читайте
  реактивное состояние через refs/геттеры).
- Нет клиентского файлового роутинга/гидратации страниц: серверный слой —
  `docs/page-render.md`, клиентские острова — отдельная задача (см.
  `adr-routing.md`).
- Пакеты не опубликованы; `PUBLISH_ORDER` в `scripts/release.mjs` ставит
  `@angarika/react` и `@angarika/vue` сразу после клиент-генератора.

## Проверка на проде

Адаптеры — клиентский слой, поэтому проверяются на реальном приложении:

1. `angarika add render react|vue` в проекте, `cd web && npm install && npm run
dev`; Vite-прокси отдаёт `/api` с бэкенда без CORS.
2. Отмена: уйти со страницы/сменить `deps` во время запроса — в Network виден
   `canceled`, в состоянии нет ошибки и «мигания» данных.
3. WS: DevTools → Network → WS; при уходе со страницы/смене `deps` сокет
   закрывается (код 1000), двойной mount в StrictMode не оставляет второго
   соединения, `reconnect()` открывает новое.
4. SSR: HTML первого ответа содержит `initialData` (значения из него видны в
   `view-source`), подписка на сервере не открывается, гидратация не даёт
   hydration mismatch.
5. Независимость: `npm ls react vue` в каталоге бэкенда — пусто; `web/` —
   единственный пакет, где живут UI-зависимости.

## Проверка

```bash
pnpm --filter @angarika/react test
pnpm --filter @angarika/vue test
pnpm --filter @angarika/client test
pnpm verify
```

Тесты адаптеров идут на vitest + jsdom: `@testing-library/react` для React и
`@vue/test-utils` для Vue, SSR-рендер проверяется `renderToString`
(`react-dom/server` и `@vue/server-renderer`). WS-подписки тестируются против
fixture, повторяющей фактический `ws.ts` генератора (`connectWsChat` +
`WebSocketLike`), плюс consumer-fixture, который проверяет типы обвязки
сгенерированного клиента. Побайтовый гейт `demo/gate.test.ts` перегенерирует
клиент демо из текущего IR и проверяет, что `RequestOptions`/`signal` не
«протухли».
