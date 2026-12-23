# Frontend-адаптер React

Статус: `@angarika/react` опубликован в линии 3.x; Vue-адаптер удалён в 2.2.
Пакет peer-only и не тянет React в бэкенд. Документ фиксирует контракт:
отмена запросов, SSR и границы ответственности между бэкендом и фронтендом.

## Зачем это

`@angarika/client` уже отдаёт самодостаточный типизированный клиент
из IR (`client.ts`, `types.ts`, `errors.ts`, `ws.ts`). Адаптеры добавляют к нему
тонкий UI-слой: провайдер клиента и три примитива — `useQuery`, `useMutation`
и `useSubscription` (WS-подписки поверх сгенерированного `ws.ts`). Никакого
собственного кэша и «магического» состояния: только отмена, актуальность
ответа, закрытие сокета и совместимость с SSR.

Правила, которые не меняются:

- **Бэкенд не зависит от UI.** `react`/`react-dom` не появляются ни в одном
  `packages/backend/*` и ни в `package.json` приложения-бэкенда; фронтенд —
  отдельный пакет `web/`.
- **Ноль runtime-зависимостей, кроме peer.** У `@angarika/react` peer
  `react >=18.2 <20`; поля `dependencies` у пакета нет.
- **Отмена — часть контракта, а не опция.** Фетчеры и мутаторы получают
  `AbortSignal` из адаптера и обязаны прокинуть его в клиент.
- **Жизненный цикл сокета — на адаптере.** `useSubscription` открывает
  соединение после mount, закрывает его при unmount/смене deps/ручном
  reconnect и не подключается на сервере.

## Пакеты

| Пакет             | Peer               | Экспорт                                                                                                    |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `@angarika/react` | `react >=18.2 <20` | `AngarikaProvider`, `useAngarika`, `useQuery`, `useMutation`, `useSubscription`                            |
| `@angarika/ui`    | `react >=18.2 <20` | `Button`, `Input`, `Textarea`, `Label`, `Card`, `Badge`, `Alert`, `Separator`, `Skeleton`, `Spinner`, `cn` |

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
import type { SubscriptionConnector } from '@angarika/react';

const chatConnector: SubscriptionConnector<ChatOutbound, ChatInbound> = (handlers) =>
  connectWsChat('/ws/chat', (url) => new WebSocket(url), handlers);
```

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

- connect в `useEffect` после mount; cleanup закрывает сокет при
  unmount, смене `deps`, `reconnect()` и в StrictMode (дубль эффекта
  закрывается, его поздние сообщения игнорируются). На сервере эффекты не
  выполняются — `isConnected` в SSR всегда `false`.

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

## `angarika add render`

Команда добавляет фронтенд в существующий backend-проект, не меняя
`package.json` бэкенда:

```bash
angarika add render
angarika add render react      # форма 2.0–2.1, синоним
angarika add render --dry-run
angarika add render --force
angarika add render --json
```

Создаётся отдельный npm-пакет `web/`:

```text
web/
  package.json        # @angarika/react + react + react-dom + vite (+ plugin)
  vite.config.ts      # dev-proxy /api → http://127.0.0.1:3000, rewrite префикса
  index.html
  tsconfig.json
  README.md
  src/main.tsx
  src/App.tsx
  src/api/client.ts   # плейсхолдер клиента (request + AbortSignal)
```

Почему так:

- `web/` — самостоятельный пакет: `cd web && npm install && npm run dev`.
  Прокси `/api/*` снимает CORS в разработке, браузер видит один origin.
- Бэкенд остаётся независимым: ни `react`, ни `react-dom` не попадают в его
  `package.json`; проверка — `npm ls react` в каталоге бэкенда пустой.
- `src/api/client.ts` — временная замена сгенерированному клиенту: уже
  принимает `AbortSignal`, поэтому `useQuery` работает без изменений, когда
  вы положите настоящий `client.ts` из `@angarika/client`.
- `--force` перезаписывает `web/` и удаляет legacy Vue-entry из проектов
  <=2.1 (`App.vue`, `main.ts`, `env.d.ts`), чтобы в `web/` не осталось двух
  точек входа. Другие файлы пользователя не удаляются.
- `--no-input` и `--yes` принимаются глобально; интерактивных вопросов у
  команды нет — шаблон всегда React (`add render vue` — exit 2).

Ограничение MVP: `add render` не создаёт workspace-конфигурацию и не ставит
зависимости — это отдельный `npm install` в `web/`. `--dir`/другие цели
`add` появятся позже.

## SSR

```tsx
import { renderToString } from 'react-dom/server';

const html = renderToString(
  <AngarikaProvider client={client}>
    <Users />
  </AngarikaProvider>,
);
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
- `onSuccess`/`onError` — уведомления, а не часть идентичности запроса.
- Нет клиентского файлового роутинга/гидратации страниц: серверный слой —
  `docs/page-render.md`, клиентские острова — отдельная задача (см.
  `adr-routing.md`).
- `PUBLISH_ORDER` в `scripts/release.mjs` ставит `@angarika/react` сразу
  после клиент-генератора.

## Проверка на проде

Адаптеры — клиентский слой, поэтому проверяются на реальном приложении:

1. `angarika add render` в проекте, `cd web && npm install && npm run
dev`; Vite-прокси отдаёт `/api` с бэкенда без CORS.
2. Отмена: уйти со страницы/сменить `deps` во время запроса — в Network виден
   `canceled`, в состоянии нет ошибки и «мигания» данных.
3. WS: DevTools → Network → WS; при уходе со страницы/смене `deps` сокет
   закрывается (код 1000), двойной mount в StrictMode не оставляет второго
   соединения, `reconnect()` открывает новое.
4. SSR: HTML первого ответа содержит `initialData` (значения из него видны в
   `view-source`), подписка на сервере не открывается, гидратация не даёт
   hydration mismatch.
5. Независимость: `npm ls react` в каталоге бэкенда — пусто; `web/` —
   единственный пакет, где живут UI-зависимости.

## Проверка

```bash
pnpm --filter @angarika/react test
pnpm --filter @angarika/client test
pnpm verify
```

Тесты адаптера идут на vitest + jsdom: `@testing-library/react`, SSR-рендер
проверяется `renderToString` (`react-dom/server`). WS-подписки тестируются против
fixture, повторяющей фактический `ws.ts` генератора (`connectWsChat` +
`WebSocketLike`), плюс consumer-fixture, который проверяет типы обвязки
сгенерированного клиента. Побайтовый гейт `demo/gate.test.ts` перегенерирует
клиент демо из текущего IR и проверяет, что `RequestOptions`/`signal` не
«протухли».
