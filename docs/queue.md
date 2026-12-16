# Queue: фоновые задачи

`QueuePort` — асинхронная очередь в ядре. Первая реализация —
`@angarika/queue` (`MemoryQueue`) — живёт в процессе, без брокера.
Durable-вариант для single-node — [`@angarika/queue-sqlite`](queue-sqlite.md)
на SQLite (at-least-once, visibility timeout, retry/DLQ).

## API

```ts
interface QueuePort {
  enqueue(name: string, payload: unknown, options?: { delayMs?: number }): Promise<string>;
  consume(handler: QueueHandler, options?: { onError?: QueueErrorHandler }): Promise<void>;
  close(): Promise<void>;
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
import { createMemoryQueue } from '@angarika/queue';

const queue = createMemoryQueue();

const done = queue.consume(
  async (task) => {
    await handle(task);
  },
  { onError: (error, task) => logger.error({ task: task.id, error }) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

await queue.close();
await done;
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
- **Graceful close.** `close()` перестаёт принимать `enqueue`, дожидается
  in-flight задач и не ждёт отложенные: держать процесс живым ради задачи,
  которую никто не гарантирует, — хуже, чем её потерять. Не вызывайте
  `close()` из хендлера: он ждёт завершения этого же хендлера.
- **Один потребитель.** Вторая `consume` на той же очереди — ошибка.

## Durable-адаптер

`@angarika/queue-sqlite` реализует тот же `QueuePort` поверх SQLite и меняет
гарантии: at-least-once, окно `visibilityTimeoutMs`, retry с backoff и DLQ
после `maxAttempts`. `consume` сам делает reserve → handler → ack/nack;
`onError` получает ошибку после решения о retry/DLQ. `enqueue` поддерживает
`delayMs`, `stats()` отдаёт `{ queued, reserved, dead }`.

```ts
import { createSqliteQueue } from '@angarika/queue-sqlite';

const queue = createSqliteQueue({ filename: './data/queue.sqlite' });
await queue.enqueue('send-mail', { to: 'user@example.com' });
```

Детали схемы, claim-транзакции, shutdown и ограничений —
в [`queue-sqlite.md`](queue-sqlite.md). In-memory адаптер остаётся для тестов
и для случаев, где потеря задачи допустима.

## Границы

Порт в ядре, адаптер в пакете: Redis/Go-sidecar подключатся тем же
контрактом, когда появится вторая нода. Очередь не заменяет storage:
хранение состояния — `StoragePort`, доставка — `QueuePort`.
