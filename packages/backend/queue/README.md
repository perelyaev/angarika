# @angarika/queue

`QueuePort` and an in-memory task queue for Angarika. At-most-once, FIFO among
ready tasks, one-shot `delayMs`, graceful `close()`.

## Install

```bash
npm i @angarika/core @angarika/queue
```

## Example

```ts
import { createMemoryQueue } from '@angarika/queue';

const queue = createMemoryQueue();

const done = queue.consume(
  async (task) => {
    console.log(task.name, task.payload);
  },
  { onError: (error, task) => console.error(task.id, error) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

await queue.close(); // ready tasks finish, delayed ones are not awaited
await done;
```

## Feature binding

```ts
import { createQueueWorkerFeature } from '@angarika/queue/feature';

app.mount(createQueueWorkerFeature(), {
  queue,
  handler: async (task) => handleTask(task),
});
```

`start()` открывает `queue.openConsumer()`, `stop()` останавливает только его
handle и ждёт in-flight; `queue.close()` остаётся владельцу очереди.

## Guarantees

- **at-most-once**: a task taken into work is never retried; a process crash
  loses it and the delayed tasks;
- **FIFO** among ready tasks; `delay` shifts the due time, it does not create a
  schedule;
- a handler error is not retried — it goes to `onError`;
- `close()` waits for in-flight tasks and accepts no new `enqueue`.

Docs: https://angarika.ru · `docs/queue.md`

MIT © Angarika contributors
