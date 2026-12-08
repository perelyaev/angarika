# @angarika/vue

Vue adapters for Angarika: `createAngarikaPlugin`, `provideAngarika`,
`useQuery`, `useMutation`, `useSubscription`.

- **Zero runtime dependencies** (only the `vue` peer, `>=3.4 <4`).
- **Cancellation first**: every fetcher/mutator receives an `AbortSignal`;
  scope dispose, deps change and refetch abort the stale request.
- **WS subscriptions**: `useSubscription` wraps the generated `connect<Name>`
  client, closes the socket in `onScopeDispose`/on deps change and never
  connects during SSR.
- **SSR-safe**: `useQuery` renders `initialData` during `renderToString`.

## Install

```bash
npm i @angarika/vue vue
```

## Example

```ts
// main.ts
import { createApp } from 'vue';
import { createAngarikaPlugin } from '@angarika/vue';
import { createClient } from './api/generated/client.js';
import App from './App.vue';

const app = createApp(App);
app.use(createAngarikaPlugin(createClient({ baseUrl: '/api' })));
app.mount('#app');
```

```vue
<!-- Users.vue -->
<script setup lang="ts">
import { useAngarika, useQuery } from '@angarika/vue';
import type { ApiClient } from './api/generated/client.js';

const client = useAngarika<ApiClient>();
const { data, error, isLoading, refetch } = useQuery(
  (signal) => client.getUsers(undefined, { signal }),
  { initialData: [], deps: [] },
);
</script>

<template>
  <p v-if="isLoading">Loading…</p>
  <button v-else-if="error" @click="refetch">Retry</button>
  <ul v-else>
    <li v-for="user in data" :key="user.id">{{ user.name }}</li>
  </ul>
</template>
```

The generated client accepts a signal as the last argument of every method
(`getUsers(query, { signal })`), so cancellation is wired end to end.

## API

### `createAngarikaPlugin(client)` / `provideAngarika(client)` / `useAngarika()`

`app.use(createAngarikaPlugin(client))` provides the client to the whole app;
`provideAngarika(client)` does the same from a `setup()`; `useAngarika()`
injects it and throws outside a provider.

### `useQuery(fetcher, options?)`

`fetcher(signal) => Promise<TData>`, options:

| Option        | Meaning                                          |
| ------------- | ------------------------------------------------ |
| `enabled`     | `false` or `ref(false)` — do not run the request |
| `deps`        | `watch` sources that restart the request         |
| `initialData` | data for the first render and for SSR            |
| `onSuccess`   | called with the fresh result                     |
| `onError`     | called with a non-abort error                    |

Result refs: `{ data, error, isLoading, refetch }`. `isLoading` is `true` only
while there is no data yet, so `initialData` does not flash a loader.
`refetch()` returns a promise and aborts the previous request.

Cancellation contract: on `onScopeDispose` (component unmount), `deps` change
and refetch the previous signal is aborted, and its response is ignored even if
the fetcher ignored the signal.

### `useMutation(mutator)`

`mutator(vars, signal) => Promise<TData>`; result:
`{ mutate, data, error, isPending, reset }`. A new `mutate` aborts the previous
request; scope dispose aborts the active one; `reset()` clears state and aborts.
`mutate` resolves with data or `undefined` (errors land in `error`).

### `useSubscription(connector, options?)`

The generator emits a WS client per route, e.g.
`connectWsChat(url, factory, handlers) → { send, close }`. Wrap it into a
connector — the composable owns the connection lifecycle:

```vue
<script setup lang="ts">
import { useSubscription } from '@angarika/vue';
import { connectWsChat, type ChatInbound, type ChatOutbound } from './api/generated/ws.js';

const connector = (handlers: {
  onMessage: (message: ChatOutbound) => void;
  onClose: (code: number, reason: string) => void;
}) => connectWsChat('/ws/chat', (url) => new WebSocket(url), handlers);

const { data, isConnected, error, send, close, reconnect } = useSubscription<
  ChatOutbound,
  ChatInbound
>(connector, { deps: [] });
</script>

<template>
  <p>{{ isConnected ? 'online' : 'offline' }}</p>
  <p v-if="error">connect error</p>
  <p>{{ data?.text }}</p>
  <button @click="send({ text: 'hi' })">send</button>
  <button @click="close">close</button>
  <button @click="reconnect">reconnect</button>
</template>
```

Options: `enabled` (`boolean | Ref<boolean>`), `deps` (`watch` sources),
`onMessage`, `onError`, `onClose`. Result refs: `{ data, error, isConnected }`
plus `send`, `close`, `reconnect`; `data` is the last received message.

Lifecycle: connects in `onMounted`, closes in `onScopeDispose` (unmount), on
`deps` change and on `reconnect()`. On the server `onMounted`/watchers do not
run, so no socket is opened and `isConnected` is `false` during SSR.

## SSR

```ts
import { createSSRApp } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { createAngarikaPlugin } from '@angarika/vue';

const app = createSSRApp(App);
app.use(createAngarikaPlugin(client));
const html = await renderToString(app);
```

Watchers do not run on the server, so the first HTML contains `initialData`;
hydrate with the same `initialData` on the client.

## Limitations (MVP)

- No cache, deduplication, retries, polling or window-focus refetching.
- No automatic reconnect/backoff: `reconnect()` is manual; `data` keeps only the
  last message and there is no history buffer.
- `fetcher` and callbacks are captured once in `setup()`: read reactive state
  through refs/getters inside them.
- `deps` accepts Vue `watch` sources (refs/getters); plain values do not react.
- No `Suspense` integration and no `useInfiniteQuery`.

Docs: https://angarika.ru

MIT © Angarika contributors
