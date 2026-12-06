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

## Fast vs rich request

По умолчанию `listen()` использует лёгкий `FastRequest` — быстрее, но
`ctx.request` не является полным `Request`. Вернуть полный объект:

```ts
listen(app, { port: 3000, richRequest: true });
```

| Возможность                               | fast (дефолт)     | richRequest: true       |
| ----------------------------------------- | ----------------- | ----------------------- |
| `request.method/url`                      | да                | да                      |
| `request.pathname`                        | да (готовый путь) | нет; путь из `ctx.path` |
| `request.headers.get/has`                 | да                | да                      |
| `request.headers.forEach/entries`         | нет               | да                      |
| `request.text()`                          | да                | да                      |
| `request.clone/json/formData/arrayBuffer` | нет               | да                      |
| `request.body` / `request.signal`         | нет               | да                      |
| `request instanceof Request`              | false             | true                    |

Старый `fast: false` работает как `richRequest: true` (legacy-алиас).
Если переданы оба флага, rich выигрывает и пишется
`listen.flags.conflict` в логгер.

Полная документация: https://angarika.ru

MIT © Angarika contributors
