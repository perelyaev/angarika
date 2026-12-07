# @angarika/websocket

WebSocket transport for Angarika on `ws`: upgrade through `App.upgrade()`, core
middleware and guards, backpressure, and a configurable `perMessageDeflate`.

## Install

```bash
npm i @angarika/core @angarika/node @angarika/websocket
```

## Example

```ts
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import { websocket } from '@angarika/websocket';

const app = createApp();

app.ws('/chat', (socket) => {
  socket.onMessage((data) => socket.send(data));
});

serve(app, { port: 3000, ...websocket(app) });
```

Docs: https://angarika.ru

MIT © Angarika contributors
