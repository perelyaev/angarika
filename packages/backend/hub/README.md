# @angarika/backend-hub

Комнаты и broadcast для WebSocket: `BrokerPort`, `LocalBroker`, авто-leave
через `onDispose`. Один процесс — локальный брокер; несколько — свой брокер.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-hub
```

## Пример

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

Полная документация: https://angarika.ru

MIT © Angarika contributors
