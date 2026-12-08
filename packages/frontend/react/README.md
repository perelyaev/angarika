# @angarika/react

React adapters for Angarika: `AngarikaProvider`, `useQuery`, `useMutation`,
`useSubscription`.

- **Zero runtime dependencies** (only the `react` peer, `>=18.2 <20`).
- **Cancellation first**: every fetcher/mutator receives an `AbortSignal`;
  unmount, deps change, refetch and StrictMode remount abort the stale request.
- **WS subscriptions**: `useSubscription` wraps the generated `connect<Name>`
  client, closes the socket on unmount/deps change and never connects during SSR.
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

### `useSubscription(connector, options?)`

The generator emits a WS client per route, e.g.
`connectWsChat(url, factory, handlers) → { send, close }`. Wrap it into a
connector — the hook owns the connection lifecycle:

```tsx
import { connectWsChat, type ChatInbound, type ChatOutbound } from './api/generated/ws.js';
import { useSubscription } from '@angarika/react';

const connector = (handlers: {
  onMessage: (message: ChatOutbound) => void;
  onClose: (code: number, reason: string) => void;
}) => connectWsChat('/ws/chat', (url) => new WebSocket(url), handlers);

function Chat({ roomId }: { roomId: string }) {
  const { data, isConnected, error, send, close, reconnect } = useSubscription<
    ChatOutbound,
    ChatInbound
  >(connector, { deps: [roomId] });

  return (
    <>
      <p>{isConnected ? 'online' : 'offline'}</p>
      {error ? <p>connect error</p> : null}
      <p>{data?.text}</p>
      <button onClick={() => send({ text: 'hi' })}>send</button>
      <button onClick={close}>close</button>
      <button onClick={reconnect}>reconnect</button>
    </>
  );
}
```

Options: `enabled`, `deps`, `onMessage`, `onError`, `onClose`. Result:
`{ data, error, isConnected, send, close, reconnect }` — `data` is the last
received message, `error` is a connection error only.

Lifecycle: connects in an effect after mount, closes on unmount, on `deps`
change and on `reconnect()`; StrictMode's double effect closes the duplicate
connection and ignores its late messages. On the server the effect never runs,
so `isConnected` is `false` during SSR.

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
- No automatic reconnect/backoff: `reconnect()` is manual; `data` keeps only the
  last message and there is no history buffer.
- `deps` is a stable-length array; changing its length between renders is a bug.
- `onSuccess`/`onError` live in refs and are not part of the query identity.
- No `Suspense` integration and no `useInfiniteQuery`.

Docs: https://angarika.ru

MIT © Angarika contributors
