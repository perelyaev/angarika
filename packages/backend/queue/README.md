# @angarika/backend-queue

`QueuePort` и in-memory очередь задач для Angarika. At-most-once, FIFO среди
готовых задач, одноразовый `delayMs`, graceful `close()`.

## Установка

```bash
npm i @angarika/backend-core @angarika/backend-queue
```

## Пример

```ts
import { createMemoryQueue } from '@angarika/backend-queue';

const queue = createMemoryQueue();

const done = queue.consume(
  async (task) => {
    console.log(task.name, task.payload);
  },
  { onError: (error, task) => console.error(task.id, error) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

await queue.close(); // готовые задачи дорабатывают, отложенные не ждут
await done;
```

## Гарантии

- **at-most-once**: задача, взятая в работу, не повторяется; падение процесса
  теряет и её, и отложенные задачи;
- **FIFO** среди готовых задач; `delay` сдвигает срок, а не создаёт расписание;
- ошибка хендлера не ретраится — уходит в `onError`;
- `close()` ждёт in-flight задачи и не принимает новые `enqueue`.

Полная документация: https://angarika.ru · `docs/queue.md`.

MIT © Angarika contributors
