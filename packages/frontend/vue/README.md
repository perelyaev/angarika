# @angarika/vue

Vue adapters for Angarika: `createAngarikaPlugin`, `provideAngarika`,
`useQuery`, `useMutation`.

- **Zero runtime dependencies** (only the `vue` peer, `>=3.4 <4`).
- **Cancellation first**: every fetcher/mutator receives an `AbortSignal`;
  scope dispose, deps change and refetch abort the stale request.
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
- `fetcher` and callbacks are captured once in `setup()`: read reactive state
  through refs/getters inside them.
- `deps` accepts Vue `watch` sources (refs/getters); plain values do not react.
- No `Suspense` integration and no `useInfiniteQuery`.

Docs: https://angarika.ru

MIT © Angarika contributors
