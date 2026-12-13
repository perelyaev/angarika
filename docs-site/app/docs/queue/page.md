# Очереди

`QueuePort` — асинхронный контракт очереди: `enqueue`, `consume`, `ack`, `nack`.
В памяти живёт `@angarika/queue`, надёжность — `@angarika/queue-sqlite` на
`node:sqlite`.

## Порты и адаптеры

```ts
import { createMemoryQueue } from '@angarika/queue';
import { createSqliteQueue } from '@angarika/queue-sqlite';

const queue = createSqliteQueue({ filename: './data/queue.sqlite' });
await queue.enqueue('email', { to: 'user@example.com' });
```

Адаптеры проходят один контракт из `@angarika/testing`, поэтому замена
in-memory на SQLite не меняет код потребителя.

## Надёжность

- доставка **at-least-once**: задача может прийти повторно — handler должен быть
  идемпотентным;
- `claim` идёт под `BEGIN IMMEDIATE` с `busy_timeout`, видимость фиксированная;
- retry с backoff, после лимита — DLQ; `stats()` показывает `queued`,
  `reserved`, `dead`;
- shutdown освобождает резервации: задачи вернутся после `reserved_until`.

## Воркер

```bash
angarika queue:work --once
angarika queue:work --queue emails
```

Воркер описан в `queue`-секции конфига (`driver`, `filename`, `handler`,
`maxAttempts`). Первый SIGINT/SIGTERM — drain и exit 0, повторный — exit 130.
Ошибка handler-а уходит в `onError`, процесс не падает. Подробности —
`docs/queue-sqlite.md` в репозитории.
