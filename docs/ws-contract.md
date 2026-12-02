# WebSocket-контракт (проект)

Статус: **проект**, код не пишется до стабилизации HTTP-транспорта (graceful shutdown,
транспортные тесты). Документ фиксирует решения, чтобы реализация не потребовала
ломающих правок ядра.

## 1. Границы

- Ядро (`@angarika/backend-core`) не знает про сокеты на уровне протокола: оно маршрутизирует
  апгрейд и отдаёт транспорту решение «принять / отклонить».
- Транспорт (`@angarika/backend-node` или нативный) владеет фреймингом, ping/pong,
  heartbeat, TLS и буферами.
- Комнаты, брокдокаст, реестр подписок — **не в ядре**. Отдельный пакет `@angarika/hub`
  (свои требования: Redis-масштабирование, свой жизненный цикл).

## 2. Апгрейд идёт через pipeline, а не мимо него

Главное требование: auth на сокете не должен жить отдельной жизнью.

```
HTTP request (Upgrade: websocket)
        │
        ▼
транспорт: FastRequest/Request ──────────────► App.upgrade(request)
                                                       │
                                                       ├─ router.match(WS, path)
                                                       ├─ middleware (auth, rate-limit, CORS)
                                                       │     └─ бросает 401/403 → reject
                                                       └─ WS-хендлер → accept
        │
        ▼
   accept: транспорт пишет 101, создаёт SocketLike, вызывает handler(socket, handshake)
   reject: транспорт отдаёт обычный HTTP-ответ (RawResponse) и закрывает соединение
```

Контракт ядра:

```ts
type UpgradeDecision =
  | { type: 'accept'; handler: SocketHandler; handshake: Handshake }
  | { type: 'reject'; response: RawResponse };

interface App {
  /** Возвращает reject, если это не апгрейд или его отклонили. */
  upgrade(request: RequestLike): Promise<UpgradeDecision>;
}
```

Транспорт вызывает `upgrade()` только если в запросе есть `Upgrade: websocket` и
`Connection: Upgrade`. Все прочие запросы идут обычным путём, без изменений.

## 3. Handshake, а не Context

`Context` — HTTP-контекст и живёт до конца запроса. Сохранять его в замыкание на
жизнь сокета нельзя, поэтому хендлер получает **снимок**:

```ts
interface Handshake {
  readonly params: Params; // из trie, например room из /chat/:room
  readonly query: URLSearchParams;
  readonly headers: HeadersLike; // read-only
}

type SocketHandler = (socket: SocketLike, handshake: Handshake) => void;
```

Всё долгоживущее — в `socket.data`. Типы устроены так, что `Context` в `SocketHandler`
не передаётся вообще: компилятор не даст сохранить HTTP-контекст на годы.

## 4. SocketLike и backpressure

`send()` возвращает **число**, а не `Promise`: на сокетной нагрузке промис на каждое
сообщение — это аллокация на каждое сообщение и лишнее GC-давление.

```ts
export const SEND_OK = 0;
export const SEND_BACKPRESSURED = 1;
export const SEND_CLOSED = 2;
export type SendStatus = 0 | 1 | 2;

export interface SocketLike {
  readonly id: string;
  readonly data: Map<string, unknown>;

  send(data: string | Uint8Array): SendStatus;
  close(code?: CloseCode, reason?: string): void;

  readonly bufferedAmount: number;
  onDrain(handler: () => void): void;

  onMessage(handler: (data: string | Uint8Array) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
  onError(handler: (error: Error) => void): void;
}
```

Семантика, которую нужно зафиксировать тестами:

| Ситуация                                               | Поведение                                             |
| ------------------------------------------------------ | ----------------------------------------------------- |
| `send()` при пустом буфере                             | `SEND_OK`                                             |
| `send()` при переполненном буфере                      | `SEND_BACKPRESSURED`, данные приняты транспортом      |
| `send()` после `close()`                               | `SEND_CLOSED`, без исключения и без молчаливой потери |
| Закрытие между проверкой `readyState` и `send()`       | гонка закрывается статусом `SEND_CLOSED`              |
| `onDrain` вызывается один раз после опустошения буфера | подписка одноразовая, повторная — через новый вызов   |

`Promise`-стиль пользователь при желании пишет сам поверх статуса; обратное
(достать статус из промиса) — невозможно.

## 5. Коды закрытия

Ядро валидирует код до передачи транспорту, чтобы опечатка пользователя не
превращалась в «невалидный frame» на уровне протокола:

Допустимые: `1000` (normal), `1001` (going away), `1011` (internal error),
`3000–4999` (application-defined). Всё остальное — ошибка вызова `close()`.

```ts
type CloseCode = 1000 | 1001 | 1011 | number; // + рантайм-валидация диапазона 3000–4999
```

## 6. Ping/pong и heartbeat

- Зона транспорта. Ядро никогда не видит ping-фреймы и не имеет API для них.
- Автоматический heartbeat (`ws` умеет из коробки) — опция транспорта, по умолчанию
  раз в 30 секунд.
- `onError` — для обрыва, ошибки фрейма, таймаута; это не `onClose`. Порядок:
  `onError` → `onClose` (если соединение не было закрыто нормально).

## 7. Данные

- `send(string | Uint8Array)`, `onMessage(string | Uint8Array)`.
- `Blob` не поддерживается: это ленивая обёртка, на горячем пути она не даёт ничего,
  а конвертация стоит копии. `Uint8Array` — общий знаменатель с Web-стандартом.
- Бинарные фреймы и текстовые различаются на уровне транспорта; ядро передаёт тип как есть.

## 8. Транспорты

- `MemoryTransport` — для тестов: виртуальные сокеты в памяти, без TCP. Если WS
  поднимается на нём без правок ядра — архитектура подтверждена.
- `@angarika/backend-node` — `ws` или `undici` WebSocket.
- Нативный (Rust/uWS) — фреймкодек первым кандидатом на натив: именно он даёт
  uWS его цифры. `WebSocketPort` уже это предполагает: транспорт меняется, ядро нет.

## 9. Что должно быть покрыто тестами до релиза WS

1. Апгрейд проходит middleware; 401 в middleware → HTTP-ответ, сокет не создан.
2. `send` после `close` → `SEND_CLOSED`.
3. Backpressure: медленный клиент, `onDrain` после опустошения.
4. Валидация кодов закрытия (1000/1001/1011/3000–4999; 1234 → ошибка).
5. Бинарные и текстовые сообщения в обе стороны.
6. Закрытие клиентом и сервером; причина и код доходят до `onClose`.
7. Полузакрытие TCP во время апгрейда и во время обмена.
8. `MemoryTransport`: тот же набор сценариев без сети.

## 10. Решённые вопросы

1. **Жизнь `handshake`** — снимок на момент апгрейда (`params`, `query`, `headers`),
   `Context` в `SocketHandler` не передаётся. Всё долгоживущее — в `socket.data`.
2. **Повторный `onMessage`** — последняя регистрация выигрывает (перезапись).
   Накопление обработчиков — фабрика багов: три подписчика на `onClose`
   и каждый думает, что он один. Так же ведут себя `onError`/`onClose`/`onDrain`.
3. **`close()` во время `onMessage`** — закрытие ставится в очередь транспорта
   и применяется после отдачи текущего фрейма; `send` сразу возвращает
   `SEND_CLOSED`. Проверено тестом в MemoryTransport.
4. **API регистрации** — оба варианта: метод-ключ `'WS'` в общем trie
   (`app.on('WS', path, handler)`) и сахар `app.ws(path, handler)`.

### Заголовки, установленные middleware до апгрейда

В нашей модели middleware не имеет API для записи заголовков ответа — он может
только бросить `HttpError` или замкнуть цепочку. Поэтому handshake-ответ
формирует транспорт, а не ядро: заголовки «иногда доходящие до WS-клиента»
получиться не могут. Если позже появится `ctx.setHeader()`, для апгрейда будет
разрешён только явно безопасный набор (subprotocol, auth), остальное —
отбрасывать.

## 11. MemoryTransport (реализовано)

`@angarika/backend-testing` — виртуальный транспорт без сети:

```ts
const transport = new MemoryTransport(app);
const { decision, socket } = await transport.upgrade(request);
```

- проходит полный путь `App.upgrade()` → middleware → accept/reject;
- `socket.enableBackpressure()` / `socket.drain()` — детерминированный backpressure;
- `socket.emitMessage()` — входящие сообщения;
- `socket.remoteClose(code, reason)` — штатное закрытие клиентом;
- `socket.simulateDrop()` — пропажа без close-фрейма (`onError` → `onClose`);
- `close()` в `onMessage` — второе сообщение в очереди не доставляется.

Покрыто 10 тестами. Нативный WS-транспорт должен пройти те же сценарии —
это и есть проверка контракта на прочность.
