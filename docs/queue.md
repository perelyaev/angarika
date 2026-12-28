# Queue: фоновые задачи

`QueuePort` принадлежит `@angarika/db`. Там же находится `MemoryQueue` —
реализация в процессе, без брокера.
Durable-вариант для single-node — [`@angarika/sqlite`](queue-sqlite.md)
на SQLite (at-least-once, visibility timeout, retry/DLQ).

## API

```ts
interface QueuePort {
  enqueue(name: string, payload: unknown, options?: { delayMs?: number }): Promise<string>;
  openConsumer(handler: QueueHandler, options?: QueueConsumeOptions): Promise<QueueConsumer>;
  /** @deprecated Используйте openConsumer(). */
  consume(handler: QueueHandler, options?: QueueConsumeOptions): Promise<void>;
  close(): Promise<void>;
}

interface QueueConsumer {
  readonly done: Promise<void>;
  stop(): Promise<void>;
}

interface QueueTask {
  id: string;
  name: string;
  payload: unknown;
  /** Номер доставки, 1-based; memory всегда 1. */
  attempts?: number;
}
```

```ts
import { createMemoryQueue } from '@angarika/db';

const queue = createMemoryQueue();

const consumer = await queue.openConsumer(
  async (task) => {
    await handle(task);
  },
  { onError: (error, task) => logger.error({ task: task.id, error }) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

await consumer.stop();
await queue.close();
```

## Семантика

- **At-most-once.** Задача, взятая хендлером, не повторяется. Падение
  процесса теряет и in-flight, и отложенные задачи — это честная цена памяти.
  Никаких ack/visibility timeout: они появятся вместе с персистентным
  адаптером, а не раньше.
- **Delay — одноразовый.** `delayMs` сдвигает момент выполнения; повторения
  нет. Расписание — отдельная фича, её не просил ни один потребитель.
- **FIFO среди готовых.** Задачи с одинаковым сроком идут в порядке
  постановки; `delay` меняет срок, а не порядок уже готовых.
- **maxSize: переполнение — отказ, не потеря.** `createMemoryQueue({ maxSize })`
  ограничивает число ожидающих задач; `enqueue` сверх лимита возвращает
  **rejected Promise** с ошибкой `Queue: переполнена`. Вызывающий обязан
  обработать отказ (`try/catch`/`.catch`), иначе переполнение уронит его
  хендлер. In-flight задача в лимит не входит: `maxSize` — глубина очереди
  ожидания, а не общий лимит работы; реальный потолок — `maxSize + concurrency`.
  Молчаливое отбрасывание запрещено: backpressure должен быть видимым.
  По умолчанию лимита нет.
- **Хранение — отсортированный массив, не heap.** Вставка `O(n log n)`;
  корректность от этого не страдает, а профиль с тысячами отложенных задач
  ещё не появился. Замена на heap — по данным, а не заранее.
- **Ошибка хендлера.** Задача считается взятой и не ретраится; ошибка уходит
  в `onError`. Если колбэка нет — ошибка игнорируется, а очередь продолжает
  работу.
- **Потеря ack/nack** в durable-адаптере приходит в `onError` как
  `QueueAckError` (`operation: 'ack' | 'nack'`, `taskId`, `cause`): это сбой
  учёта, а не ошибка handler-а, и по типу их можно различить.
- **Остановка и закрытие.** `consumer.stop()` идемпотентен: прекращает новые
  захваты, дожидается только своих in-flight задач и не закрывает очередь.
  `close()` принадлежит владельцу адаптера: перестаёт принимать `enqueue`,
  дожидается in-flight и не ждёт отложенные задачи. Не вызывайте `close()`
  из хендлера: он ждёт завершения этого же хендлера.
- **Один активный потребитель.** Второй `openConsumer` на том же инстансе
  очереди — ошибка. После `stop()` можно открыть следующего, пока очередь
  не закрыта. Legacy `consume()` оставлен как `@deprecated`-обёртка 1.x:
  остановить такого потребителя без закрытия очереди нельзя. Удаление
  запланировано на **4.0** (мажор): в 3.x сигнатура остаётся публичной.

## Durable-адаптер

`@angarika/sqlite` реализует тот же `QueuePort` поверх SQLite и меняет
гарантии: at-least-once, окно `visibilityTimeoutMs`, retry с backoff и DLQ
после `maxAttempts`. `openConsumer` сам делает reserve → handler → ack/nack;
`onError` получает ошибку после решения о retry/DLQ. `enqueue` поддерживает
`delayMs`, `stats()` отдаёт `{ queued, reserved, dead }`.

Все адаптеры принимают `maxPayloadBytes`: `enqueue` отклоняет JSON-payload
больше лимита `RangeError`-ом, не записывая задачу. По умолчанию лимита нет —
задавайте его под размер задачи и лимиты SQLite/Redis.

```ts
import { createQueue } from '@angarika/sqlite';

const queue = createQueue({ filename: './data/queue.sqlite' });
await queue.enqueue('send-mail', { to: 'user@example.com' });
```

Детали схемы, claim-транзакции, shutdown и ограничений —
в [`queue-sqlite.md`](queue-sqlite.md). In-memory адаптер остаётся для тестов
и для случаев, где потеря задачи допустима.

## Границы

Порт в `@angarika/db`; адаптеры — `@angarika/sqlite`, `@angarika/postgres` и
`@angarika/redis` (Lua `EVAL`, один hash-tag на очередь для Redis Cluster).
Очередь не заменяет storage:
хранение состояния — `StoragePort`, доставка — `QueuePort`.
