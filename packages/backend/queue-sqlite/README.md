# @angarika/queue-sqlite

Durable `QueuePort` for Angarika on built-in `node:sqlite`. At-least-once,
visibility timeout, retry with backoff, dead-letter table, graceful shutdown.
Several worker processes can share one SQLite file.

## Install

```bash
npm i @angarika/core @angarika/queue-sqlite
```

## Example

```ts
import { createSqliteQueue } from '@angarika/queue-sqlite';

const queue = createSqliteQueue({ filename: './data/queue.sqlite' });

const done = queue.consume(
  async (task) => {
    // The handler must be idempotent: delivery is at-least-once.
    await handle(task);
  },
  { onError: (error, task) => console.error(task.id, error) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

const stats = await queue.stats(); // { queued, reserved, dead }

await queue.close();
await done;
```

## Guarantees

- **at-least-once**: a reserved task returns to the queue after the visibility
  window; duplicates are possible and must be handled by the consumer;
- a successful handler deletes the task (`ack`); a handler error applies
  exponential backoff and moves the task to `queue_dead_letters` after
  `maxAttempts`;
- `BEGIN IMMEDIATE` + `busy_timeout` keep two workers from claiming the same
  task;
- `close()` stops claiming, drains in-flight work for `drainTimeoutMs`, then
  releases its reserved tasks with backoff and closes SQLite;
- `stats()` reports `queued`, `reserved`, `dead` for the configured queue name.
- `task.attempts` is the 1-based delivery number;
- `dlqList({ limit, cursor })` returns dead letters with payload, attempts,
  reason and failedAt. Payload/reason may contain PII — redact before exposing.
- `dlqRequeue(id)` clones a dead letter via `enqueue` and returns `{ taskId }`;
  the original stays, the clone starts at attempts 1, and the call is not
  idempotent. Raw payload → `CannotRequeueError`; missing id → `DlqNotFoundError`.

Docs: https://angarika.ru · `docs/queue-sqlite.md`

MIT © Angarika contributors
