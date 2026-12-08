# @angarika/react

React adapters for Angarika: `AngarikaProvider`, `useQuery`, `useMutation`.

- **Zero runtime dependencies** (only the `react` peer, `>=18.2 <20`).
- **Cancellation first**: every fetcher/mutator receives an `AbortSignal`;
  unmount, deps change, refetch and StrictMode remount abort the stale request.
- **SSR-safe**: `useQuery` renders `initialData` during `renderToString`.

## Install

```bash
npm i @angarika/react react react-dom
```

## Example

```tsx
import { AngarikaProvider, useQuery } from '@angarika/react';
import { createClient } from './api/generated/client.js';

const client = createClient({ baseUrl: '/api' });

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

The generated client accepts a signal as the last argument of every method
(`getUsers(query, { signal })`), so cancellation is wired end to end.

## API

### `AngarikaProvider` / `useAngarika`

`<AngarikaProvider client={client}>` puts the client into React context;
`useAngarika<TClient>()` reads it and throws outside the provider.

### `useQuery(fetcher, options?)`

`fetcher(signal) => Promise<TData>`, options:

| Option        | Meaning                                                 |
| ------------- | ------------------------------------------------------- |
| `enabled`     | `false` — do not run the request                        |
| `deps`        | values that restart the request (like `useEffect` deps) |
| `initialData` | data for the first render and for SSR                   |
| `onSuccess`   | called with the fresh result                            |
| `onError`     | called with a non-abort error                           |

Result: `{ data, error, isLoading, refetch }`. `isLoading` is `true` only while
there is no data yet (TanStack-style), so `initialData` does not flash a loader.
`refetch()` starts a new request and aborts the previous one.

Cancellation contract: on unmount, deps change and refetch the previous signal
is aborted, and its response is ignored even if the fetcher ignored the signal.
StrictMode-safe: the double mount never leaks an `AbortError` into state.

### `useMutation(mutator)`

`mutator(vars, signal) => Promise<TData>`; result:
`{ mutate, data, error, isPending, reset }`. A new `mutate` aborts the previous
request; unmount aborts the active one; `reset()` clears state and aborts.
`mutate` resolves with data or `undefined` (errors land in `error`).

## SSR

```tsx
import { renderToString } from 'react-dom/server';

const html = renderToString(
  <AngarikaProvider client={client}>
    <Users />
  </AngarikaProvider>,
);
```

Effects do not run on the server, so the first HTML contains `initialData`;
hydrate with the same `initialData` on the client.

## Limitations (MVP)

- No cache, deduplication, retries, polling or window-focus refetching.
- `deps` is a stable-length array; changing its length between renders is a bug.
- `onSuccess`/`onError` live in refs and are not part of the query identity.
- No `Suspense` integration and no `useInfiniteQuery`.

Docs: https://angarika.ru

MIT © Angarika contributors
