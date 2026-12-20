# @angarika/testing

`MemoryTransport` for tests: virtual sockets and WS upgrades without a network,
with manual control over backpressure and closing.

## Install

```bash
npm i -D @angarika/testing @angarika/core
```

## Example

```ts
import { createApp } from '@angarika/core';
import { MemoryTransport } from '@angarika/testing';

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

## Contract suites

`describeQueuePortContract`, `describeAtLeastOnceQueueContract`,
`describeDeadLetterQueueContract`, `describeStorageContract`,
`describeRateLimitContract`, `describeMailContract` и
`describeMigrationStoreContract` рассчитаны на **последовательный** запуск
тестов внутри одного файла: сьюты используют общее module-level
состояние/часы. Конкурентный запуск тестов одного файла не поддерживается.
Запускайте адаптеры в отдельных тестовых файлах или последовательно.

Эталонные memory-реализации для сьютов и разработки: `MemoryMail`,
`MemoryMigrationStore`, `MemoryTransport`.

Docs: https://angarika.ru

MIT © Angarika contributors
