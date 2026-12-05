# @angarika/backend-node

Транспорт `node:http` поверх стандартных `Request`/`Response`: graceful
shutdown, состояния сокетов, лимит тела и быстрый режим.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-node
```

## Пример

```ts
import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp();
app.get('/health', () => ({ ok: true }));

const server = listen(app, { port: 3000 });
await server.ready();

process.on('SIGTERM', () => {
  void server.shutdown().then((result) => {
    process.exit(result === 'drained' ? 0 : 1);
  });
});
```

Полная документация: https://angarika.ru

MIT © Angarika contributors
