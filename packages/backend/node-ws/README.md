# @angarika/backend-node-ws

WebSocket transport for Angarika on `ws`: upgrade through `App.upgrade()`, core
middleware and guards, backpressure, and a configurable `perMessageDeflate`.

## Install

```bash
npm i @angarika/backend-core @angarika/backend-node @angarika/backend-node-ws
```

## Example

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';

const app = createApp();

app.ws('/chat', (socket) => {
  socket.onMessage((data) => socket.send(data));
});

listen(app, { port: 3000, upgrade: upgradeWebSockets(app) });
```

Docs: https://angarika.ru

MIT © Angarika contributors
