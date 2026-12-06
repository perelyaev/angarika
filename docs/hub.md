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

`createHub({ broker?, logger?, storage?, historyTtlMs?, historyLimit?, onHistoryError? })`
→ `join` / `leave` / `broadcast` / `rooms` / `size` / `history` / `drainHistory`.

`createLocalBroker()` — реализация `BrokerPort` в процессе.

## История и replay

История — opt-in: без `storage` `hub.history()` возвращает `[]`.

```ts
import { createMemoryStorage } from '@angarika/backend-storage';
import { createHub } from '@angarika/backend-hub';

const hub = createHub({
  storage: createMemoryStorage(),
  historyTtlMs: 24 * 60 * 60 * 1000,
  historyLimit: 100,
});

hub.broadcast('room', 'hello');

// Для тестов и graceful shutdown: дождаться in-flight записей.
await hub.drainHistory();
const records = await hub.history('room');
// [{ seq: 1, at: ..., data: 'hello' }]
```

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
- **Broadcast остаётся синхронным.** История — fire-and-forget: seq
  присваивается синхронно, доставка идёт сразу, запись в storage — после.
  `drainHistory()` дожидается in-flight записей для тестов и graceful
  shutdown. Альтернатива «async broadcast» отклонена: она меняла бы API
  всех вызовов ради вторичной цели.
- **Per-record ключи.** `hub:<room>:<seq>` с zero-padding до 10 цифр;
  один ключ на комнату означал бы перепаковку всего массива на каждом
  broadcast. `history()` делает `keys(prefix)` + N `get` — O(N), это
  записано в контракте порта; Redis-адаптер сможет оптимизировать.
- **TTL — фактическая очистка.** `historyLimit` (по умолчанию 100) —
  ориентир для `history()` и бюджета, а не жёсткое кольцо; retention — TTL
  записей (`historyTtlMs`, по умолчанию 24 часа). Явный `delete` старейшей
  записи на горячем пути не делаем.
- **История per-node.** Узел хранит только свой трафик; порядок между
  узлами `BrokerPort` не гарантирует. Для мультиузла нужна отдельная
  история у брокера/БД, не этот адаптер.
- **Best-effort.** Падение процесса между доставкой и записью может
  потерять последние записи. Ошибка записи уходит в `onHistoryError`/логгер,
  но не в `broadcast`; это та же честная граница, что at-most-once у очереди.

## Не делаем (скоуп-гейт)

presence/typing-статусы, метрики комнат, per-subscriber фильтры payload,
мультиузловая история, жёсткое кольцо на диске.
