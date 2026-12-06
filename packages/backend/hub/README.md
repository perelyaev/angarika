# @angarika/backend-hub

Rooms and broadcast for WebSocket: `BrokerPort`, `LocalBroker`, and auto-leave
through `onDispose`. One process — the local broker; several processes — your
own broker.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-hub
```

## Example

```ts
import { createApp } from '@angarika/backend-core';
import { createHub } from '@angarika/backend-hub';

const hub = createHub();
const app = createApp();

app.ws('/chat', (socket) => {
  hub.join('lobby', socket);

  socket.onMessage((data) => {
    const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
    hub.broadcast('lobby', text);
  });
});
```

Docs: https://angarika.ru

MIT © Angarika contributors
