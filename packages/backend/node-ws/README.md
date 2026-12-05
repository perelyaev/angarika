# @angarika/backend-node-ws

WebSocket-транспорт для Angarika на `ws`: апгрейд через `App.upgrade()`,
middleware и guards ядра, backpressure и настраиваемый `perMessageDeflate`.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-node @angarika/backend-node-ws
```

## Пример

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

Полная документация: https://angarika.ru

MIT © Angarika contributors
