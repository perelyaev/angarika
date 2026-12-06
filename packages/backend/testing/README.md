# @angarika/backend-testing

`MemoryTransport` for tests: virtual sockets and WS upgrades without a network,
with manual control over backpressure and closing.

## Install

```bash
npm i -D @angarika/backend-testing @angarika/backend-core
```

## Example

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
  result.socket?.send('hello');
}
```

Docs: https://angarika.ru

MIT © Angarika contributors
