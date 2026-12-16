# Очереди

`QueuePort` — минимальный контракт: `enqueue`, `consume`, `close`. Отдельных
`ack`/`nack` в публичном порте нет: судьбу задачи решает адаптер.

```ts
import { createSqliteQueue } from '@angarika/queue-sqlite';

const queue = createSqliteQueue({
  filename: './data/queue.sqlite',
  queue: 'default',
  maxAttempts: 5,
  visibilityTimeoutMs: 300_000,
});

await queue.enqueue('email', { to: 'user@example.com' });
const stats = await queue.stats();
// { queued, reserved, dead }
```

## Порты и адаптеры

| Адаптер                    | Гарантия      | Ошибка handler         | Retry / DLQ               | Задержка  |
| -------------------------- | ------------- | ---------------------- | ------------------------- | --------- |
| `@angarika/queue` (memory) | at-most-once  | `onError`, без повтора | нет                       | `delayMs` |
| `@angarika/queue-sqlite`   | at-least-once | retry с backoff        | после `maxAttempts` → DLQ | `delayMs` |

Одинаковая форма `QueuePort` **не означает** одинаковые гарантии. In-memory
адаптер теряет задачу при падении процесса; SQLite-адаптер может доставить её
повторно. Общий контракт-сьют — `@angarika/testing`:
`describeQueuePortContract` для всех адаптеров и
`describeAtLeastOnceQueueContract` для SQLite (часы + `stats`). Memory проходит
только базовый уровень, его at-most-once зафиксирован в пакете.

## Надёжность

- **at-least-once**: handler должен быть идемпотентным; дубли возможны после
  падения воркера, истечения visibility и shutdown-release;
- `task.attempts` — номер доставки, 1-based; memory всегда отдаёт `1`;
- claim идёт под `BEGIN IMMEDIATE`, с `busy_timeout`; `visibilityTimeoutMs`
  настраивается, heartbeat пока нет — окно фиксированное;
- ошибка handler → backoff, затем DLQ; `stats()` показывает `queued`,
  `reserved`, `dead`;
- `close()` останавливает claim, ждёт in-flight до `drainTimeoutMs`, затем
  освобождает свои резервации в `queued`;
- FIFO не гарантирован в SQLite-пути (retry/backoff и конкуренты); memory-адаптер
  держит FIFO среди готовых задач;
- один SQLite writer; `:memory:` не поддерживается.

### DLQ-инспекция

`SqliteQueue.dlqList({ limit, cursor })` отдаёт страницу
`{ entries, nextCursor? }` с `payload`, `attempts`, `reason`, `failedAt`.
`reason` — причина попадания в DLQ: ошибка handler-а или `visibility-timeout`
при истечении окна;
нераспарсенный payload возвращается строкой. Порядок — `failed_at DESC,
id DESC`; cursor непрозрачный.

`dlqRequeue(id)` создаёт клон через обычный `enqueue` и возвращает
`{ taskId }`; оригинал остаётся в DLQ. Клон начинает `attempts` с 1.
Requeue не идемпотентен: повторный вызов создаёт второй клон. Нераспарсенный
payload — `CannotRequeueError` (`raw_payload`), отсутствующий id —
`DlqNotFoundError` (`dlq_not_found`).

## Воркер

```ts
// angarika.config.ts
export default {
  app: './src/app.ts',
  queue: {
    driver: 'sqlite',
    filename: './data/queue.sqlite',
    handler: './src/queue-worker.ts',
    maxAttempts: 5,
  },
};
```

```ts
// src/queue-worker.ts
import type { QueueTask } from '@angarika/core';

export async function handle(task: QueueTask): Promise<void> {
  if (task.name === 'email') {
    await sendEmail(task.payload);
  }
}
```

```bash
angarika queue:work --once          # обработать доступные и выйти
angarika queue:work                 # до SIGINT/SIGTERM
angarika queue:work --queue emails
```

Первый SIGINT/SIGTERM — `close()`, drain и exit 0 только после него; повторный
сигнал — exit 130. Ошибка handler уходит в `onError`, процесс живёт; retry/DLQ
решает адаптер. `--once` ждёт, пока `queued` и `reserved` опустеют, включая
отложенные задачи.

## Ограничения

- нет heartbeat: handler дольше `visibilityTimeoutMs` может быть взят повторно;
- нет серверного планировщика/cron; только `delayMs`;
- нет cross-process wakeup — polling;
- метрики очереди — отдельный слой, не входит в MVP.
