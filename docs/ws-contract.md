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
5. **`onDrain` — эпизод backpressure, а не поток.** Подписка одноразовая:
   срабатывает один раз на эпизод «`send` → `SEND_BACKPRESSURED` → буфер осушен».
   Для следующего эпизода хендлер перерегистрируется внутри обработчика.
   - Если зарегистрировать `onDrain` до первого переполнения, он **не**
     срабатывает: ждёт реального `SEND_BACKPRESSURED`.
   - Если буфер уже осушен к моменту регистрации (эпизод завершился без
     подписки), `onDrain` вызывается **синхронно** из `onDrain()`.
   - Один тест на два эпизода закрепляет контракт: send → overflow → drain →
     перерегистрация → send → overflow → drain.

### Канал handshake-ответа

Решение «middleware не пишет заголовки» исключало грязные баги, но оставляло
приложение без выбора subprotocol. Канал добавлен явно и узко:

```ts
app.use(async (ctx, next) => {
  ctx.webSocket({ subprotocol: 'v2' }); // из middleware, до апгрейда
  await next();
});
```

- `UpgradeAccept` получает `subprotocol?: string` и `headers?: readonly [string, string][]`.
- Ядро валидирует: subprotocol, которого клиент не предлагал в
  `Sec-WebSocket-Protocol`, — `reject 400` (`invalid_subprotocol`).
- Заголовки пропускаются только по whitelist (сейчас — `sec-websocket-protocol`),
  остальные молча отбрасываются. «Иногда доходящие» заголовки — худший вид бага.

### Кто что валидирует

| Зона                                                                                         | Ответственный                 |
| -------------------------------------------------------------------------------------------- | ----------------------------- |
| RFC 6455 handshake: `Upgrade: websocket`, `Connection: upgrade`, `Sec-WebSocket-Key`, версия | транспорт (это байты и ключ)  |
| Есть ли WS-роут для пути, прошёл ли middleware, какой subprotocol выбрать                    | ядро (`App.upgrade`)          |
| `101 Switching Protocols`, Sec-WebSocket-Accept, выбор subprotocol-заголовка                 | транспорт, по `UpgradeAccept` |

`App.upgrade()` асинхронен (middleware с `await`), поэтому `WebSocketPort.upgrade`
асинхронный: транспорт не решает «это не WS» сам — он вызывает ядро и получает
`UpgradeDecision`.

### 204 против 403

На HTTP-пути middleware без `next()` даёт `204`: запрос обработан, тела нет.
На апгрейде — `403`: handshake-ответ обязан быть терминальным, `204` без тела
для него бессмыслен. Это осознанное расхождение двух путей, а не случайность.

## 11. MemoryTransport (реализовано)

`@angarika/backend-testing` — виртуальный транспорт без сети:

```ts
const transport = new MemoryTransport(app);
const { decision, socket } = await transport.upgrade(request);
```

- проходит полный путь `App.upgrade()` → middleware → accept/reject;
- `socket.enableBackpressure()` / `socket.drain()` — детерминированный backpressure;
- `socket.emitMessage()` — входящие сообщения;
- `socket.remoteClose(code, reason)` — штатное закрытие клиентом; неотправленная
  очередь при этом дропается без доставки (клиент уже не читает);
- `socket.simulateDrop()` — пропажа без close-фрейма (`onError` → `onClose`);
- `close()` в `onMessage` — второе сообщение в очереди не доставляется.

Покрыто 11 тестами. Нативный WS-транспорт должен пройти те же сценарии —
это и есть проверка контракта на прочность.

## 12. Нативная реализация на Node (`@angarika/backend-node-ws`)

Отдельный пакет с жёсткой зависимостью `ws` (не optional peer: «optional» у npm
не optional — peer ставится автоматически с npm 7 и даёт класс багов
«у меня WS не работает»).

Что реальный транспорт потребовал, чего MemoryTransport «прощал»:

| Место             | MemoryTransport                        | Реальный `ws`                                                                                                                            |
| ----------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| handshake         | отсутствует                            | `WebSocketServer({ noServer: true })` + `handleUpgrade`                                                                                  |
| выбор subprotocol | поле в decision, никто не проверяет    | `handleProtocols` — единственный доступ к handshake-ответу; выбранный ядром протокол передаётся через `WeakMap<IncomingMessage, string>` |
| отказ апгрейда    | просто `decision.type === 'reject'`    | ручной HTTP-ответ в сокет (`STATUS_CODES`, `Content-Length`, `Connection: close`), иначе клиент висит                                    |
| backpressure      | `drain()` вызывает `onDrain` мгновенно | у `ws` нет события drain — порог `bufferedAmount` + опрос каждые 10 мс                                                                   |
| состояние         | не применимо                           | `setState('ws')` на существующем TCP: `stats().connections` остаётся 1, `states.ws = 1`, `inFlight = 0`                                  |
| shutdown          | не применимо                           | `closeIdleConnections` не закрывает WS (соединение не idle для Node) — срабатывает таймаут                                               |

Прочее:

- `perMessageDeflate` отключён по умолчанию и передаётся в конструктор `ws`
  **явно** (а не полагается на дефолт): тест проверяет, что клиент с
  `perMessageDeflate: true` не получает согласования (`client.extensions === ''`);
- `WsSocket.onMessage` перезаписывает поле, а не добавляет слушателя — контракт
  «последняя регистрация выигрывает» соблюдён и на `ws`;
- при `readyState !== OPEN` `send()` возвращает `SEND_CLOSED`;
- тест `shutdown` подтвердил: открытый WS закрывается по таймауту (500 мс в тесте),
  а не мгновенно — это ожидаемое поведение «стрим без конца».

### Известные ограничения (не полируем)

- `WeakMap` для subprotocol зависит от внутренностей `ws` (что `handleProtocols`
  вызывается синхронно внутри `handleUpgrade`). Работает, покрыто тестом, но при
  переходе на Rust реализуется напрямую — помечено комментарием в коде.
- Backpressure на реальном сокете недетерминирован: тест использует порог
  `bufferedAmount` и нечитающий клиент, что проверяет порог и опрос, но не
  гарантирует одинаковое число `SEND_BACKPRESSURED` от запуска к запуску.
- Drain определяется опросом каждые ~10 мс (в `ws` нет события опустошения
  буфера); латентность осушения — до интервала опроса.

### Батчинг записи (11c)

`WsSocket` включает cork/uncork на синхронный сегмент исполнения: цикл `send`
в одном хендлере уходит **меньшим числом `writev`** (не обязательно одним:
libuv склеивает партиями). Контракт:

- окно — до конца текущего микротаска; `await` разрывает окно (это не баг:
  flush уходит до любого I/O, латентность не страдает);
- ожидаемая победа — broadcast и циклы отправки, не разрозненные async-send
  и не эхо 1:1;
- `close()` сбрасывает очередь до close-фрейма — ни одно отправленное
  сообщение не теряется;
- батчинг гарантирован для **несжатых** отправок (`perMessageDeflate`
  отключён по умолчанию); при включении сжатия `ws.send` асинхронен, окно
  не гарантируется, ordering держит очередь `ws`;
- cork/uncork — приватное `_socket` с feature-detect: нет метода — батчинг
  выключен, `send` работает как раньше; при переходе на Rust-транспорт
  делается нативно;
- порог 32 КБ — досрочный flush, чтобы окно не копило лишнее.

### WS-auth и lifecycle (№14)

- **Guards WS-роута:** `app.ws(path, { guards, handler })`; исполняются в
  `App.upgrade()` после middleware и до accept. Отказ — обычный HTTP
  `401`/`403`, сокет не создаётся.
- **`Handshake.principal`** — снимок на момент апгрейда; отзыв роли его не
  меняет, критичные действия обязаны перепроверять права (docs/auth.md).
- **`messages` в WS-опциях** — `{ inbound?, outbound? }` со Standard Schema:
  ядро их не валидирует (hub гоняет строки), поле нужно генераторам
  (клиент, документация). Без схем подписка остаётся нетипизированной.
- **`onDispose`** — множественная подписка на закрытие (hub, метрики), не
  пересекается с `onClose` («последняя регистрация выигрывает»). Hub
  использует её для авто-leave, не занимая пользовательский обработчик.

## 13. Sweep вместо closeIdleConnections

`shutdown` больше не полагается на `server.closeIdleConnections()`: Node не знает
про наши состояния, стримы и WS. Вместо этого — обход реестра:

- соединение в состоянии `idle` — `destroy()` сразу;
- `reading`/`writing`/`streaming`/`ws` — не трогаем, их ответ уходит с
  `Connection: close`, а таймаут добивает остальных.

Расхождение двух определений idle теперь видно в тестах: соединение, которое
Node не считает idle (недочитанный запрос, WS), sweep не закрывает, и оно
доходит до таймаута — так и должно быть.
