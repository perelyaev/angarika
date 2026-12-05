# @angarika/backend-testing

`MemoryTransport` для тестов: виртуальные сокеты и WS-апгрейды без сети,
с ручным управлением backpressure и закрытием.

## Установка

```bash
npm i -D @angarika/backend-testing @angarika/backend-core
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { MemoryTransport } from '@angarika/backend-testing';

const app = createApp();
app.ws('/chat', (socket) => {
  socket.onMessage((data) => socket.send(data));
});

const transport = new MemoryTransport(app);
const result = await transport.upgrade(new Request('http://localhost/chat'));

if (result.decision.type === 'accept') {
  result.socket?.send('привет');
}
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
