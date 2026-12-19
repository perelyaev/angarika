# @angarika/hub

Rooms and broadcast for WebSocket: `BrokerPort`, `LocalBroker`, and auto-leave
through `onDispose`. One process — the local broker; several processes — your
own broker.

## Install

```bash
npm i @angarika/core @angarika/hub
```

## Example

```ts
import { createApp } from '@angarika/core';
import { createHub } from '@angarika/hub';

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

## Feature binding

```ts
import { createHubFeature } from '@angarika/hub/feature';

app.mount(createHubFeature(), {
  hub,
  webSocket: {
    path: '/chat',
    handler: (socket) => {
      hub.join('lobby', socket);
    },
  },
});
```

`stop()` ждёт `hub.drainHistory()`; соединения, комнаты и бизнес-логика
остаются у хоста.

Docs: https://angarika.ru

MIT © Angarika contributors
