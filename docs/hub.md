# Hub: комнаты и broadcast

## API

```ts
import { createHub } from '@angarika/backend-hub';

const hub = createHub(); // LocalBroker по умолчанию

app.ws('/chat/:room', {
  guards: [requireAuth()],
  handler: (socket, handshake) => {
    const room = handshake.params.room ?? 'general';
    hub.join(room, socket);
    socket.onMessage((data) => hub.broadcast(room, String(data)));
  },
});
```

`createHub({ broker?, logger? })` → `join` / `leave` / `broadcast` / `rooms` /
`size`. `createLocalBroker()` — реализация `BrokerPort` в процессе.

## Решения

- **Отдельный пакет**: зависит только от ядра (`SocketLike`), не от node-пакета.
- **Ручной `join`**: никакого DSL в `RouteOptions`; динамические комнаты
  (по principal, `chat:#123`) живут в хендлере.
- **WS-auth**: `app.ws(path, { guards, handler })`; guards исполняются в
  `App.upgrade()` до accept, отказ — обычный HTTP `401`/`403`.
  `Handshake.principal` — снимок на момент апгрейда; критичные действия
  обязаны перепроверять права (docs/auth.md).
- **Авто-leave через `onDispose`**: множественная подписка на закрытие,
  не пересекается с `onClose` («последняя регистрация выигрывает»).
  Сокет закрылся — участник ушёл, таймеров нет.
- **`BrokerPort`**: `publish(channel, message)` / `subscribe(channel, handler)`.
  Содержимое не интерпретируется, порядок между узлами не гарантируется.
  `LocalBroker` — по умолчанию; Redis/NATS — тем же контрактом, когда
  появится вторая нода (гейт «две реализации»: аргумент — реальная
  многонодовость, не гипотеза).
- **Формат событий**: сырой текст; конвенция `{ type, payload }` — в
  приложении. Binary — когда появится realtime-клиент.
- **Логи**: `hub.join`/`hub.leave` — `debug`, `channel: 'ws'`; upgrade/close
  уже логирует транспорт, hub не дублирует.

## Не делаем (скоуп-гейт)

presence/typing-статусы, history/replay (нужен `StoragePort`), метрики комнат,
per-subscriber фильтры payload.
