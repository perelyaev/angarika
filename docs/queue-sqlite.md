# SQLite QueuePort: durable-очередь

```ts
import { createQueue } from '@angarika/sqlite';

const queue = createQueue({
  filename: './data/queue.sqlite',
  queue: 'default',
});

const done = queue.consume(
  async (task) => {
    await handle(task);
  },
  { onError: (error, task) => logger.error({ task: task.id, error }) },
);

await queue.enqueue('send-mail', { to: 'user@example.com' });
await queue.enqueue('remind', { id: 42 }, { delayMs: 60_000 });

const stats = await queue.stats(); // { queued, reserved, dead }
await queue.close();
await done;
```

Один файл SQLite, без брокера. Node ≥24 — встроенный `node:sqlite`, без
`better-sqlite3`. Несколько процессов-воркеров могут работать с одним файлом.

## Опции

| Опция                 | По умолчанию | Что делает                                  |
| --------------------- | ------------ | ------------------------------------------- |
| `filename`            | —            | файл БД; `:memory:` не поддерживается       |
| `queue`               | `default`    | имя очереди в общем файле                   |
| `visibilityTimeoutMs` | 300 000      | окно резервирования; heartbeat пока нет     |
| `maxAttempts`         | 5            | сколько claim-ов выдерживает задача         |
| `pollIntervalMs`      | 100          | пауза между пустыми claim-ами               |
| `batchSize`           | 20           | задач за один claim и одновременно в работе |
| `drainTimeoutMs`      | 10 000       | сколько `close()` ждёт in-flight            |
| `failedTtlMs`         | 30 дней      | время жизни записи в DLQ                    |
| `busyTimeoutMs`       | 5 000        | ожидание writer-а при двух процессах        |
| `now`                 | `Date.now`   | источник времени для тестов                 |

`:memory:` отклоняется: миграция и runtime используют разные соединения, а
каждое соединение к `:memory:` — отдельная БД. Для тестов — временный файл.

## Схема и миграции

Таблицы создаёт внутренняя миграция `001_queue_schema` через
`@angarika/db` и SQLite-драйвер `SqliteMigrationStore` из
`@angarika/sqlite`; ad-hoc `CREATE TABLE` в runtime нет.

```sql
queue_jobs(id, queue, name, payload, status, attempts, max_attempts,
           available_at, reserved_until, reserved_by, last_error,
           created_at, updated_at)
queue_dead_letters(id, queue, name, payload, attempts, error, failed_at)
```

Индексы: `queue_jobs_claim(queue, status, available_at)`,
`queue_jobs_visibility(status, reserved_until)`,
`queue_dead_letters_failed_at(failed_at)` — последний нужен TTL-очистке DLQ.

- `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout` включаются при
  открытии; WAL переживает падение процесса.
- `up` миграции менять нельзя: раннер сверяет checksum. Изменение схемы —
  только новой миграцией.
- Два процесса на свежем файле: второй после ожидания writer-а повторяет
  проигранную гонку миграции и видит уже применённую историю. Штатная работа
  сериализуется `BEGIN IMMEDIATE`.

## Claim и воркеры

Один claim — одна транзакция `BEGIN IMMEDIATE`:

1. просроченные `reserved` возвращаются в `queued`; если `attempts` уже
   исчерпал `max_attempts` — задача уходит в DLQ (иначе она бы
   перезахватывалась бесконечно);
2. раз в час (по часам очереди) чистится DLQ;
3. `SELECT ... ORDER BY available_at, id LIMIT batchSize`;
4. `UPDATE ... SET status='reserved', attempts=attempts+1,
reserved_until=now+visibilityTimeoutMs, reserved_by=consumerId
WHERE id IN (...) AND status='queued' RETURNING ...`;
5. `COMMIT`.

`BEGIN IMMEDIATE` — единственная защита от двух воркеров на одной задаче:
второй ждёт на `busy_timeout`, а не получает `SQLITE_BUSY`. Задачи одной
пачки обрабатываются параллельно; `batchSize` — это и лимит in-flight.

## Retry, DLQ и ack

- `attempts` инкрементируется **на claim**, а не на завершении.
- Успех — `DELETE` только своей резервации (`id + reserved_by`). Если после
  visibility takeover задачу взял другой воркер, поздний `ack` — no-op:
  задача остаётся у нового владельца. Повторный `ack` идемпотентен.
- `SQLITE_BUSY` на claim/nack/ack — транзиентный: claim повторяется на
  следующем тике, nack/ack оставляют задачу до visibility timeout.
  Потеря ack/nack сообщается в `onError` типом `QueueAckError`
  (`operation`, `taskId`, `cause`), чтобы не путать её с ошибкой handler-а.
- Ошибка — `available_at = now + min(1000 * 2^attempts + jitter, 60_000)`.
  База и потолок зафиксированы в адаптере; `jitter` — до 1 с. `onError`
  вызывается после решения о retry/DLQ и получает исходную ошибку и задачу.
  Исключение из самого `onError` воркер не останавливает: судьба задачи уже
  решена.
- `attempts >= max_attempts` — запись в `queue_dead_letters` и удаление job
  в той же транзакции.
- Истёкшее окно `reserved` без ошибки handler-а: `attempts < max_attempts` →
  сразу `queued` (окно уже отслужило), иначе → DLQ.
- Payload — JSON round-trip: `undefined`, функции и `BigInt` дают `TypeError`;
  `Date` вернётся строкой.

## Shutdown

`close()`:

1. останавливает claim и будит poller;
2. ждёт in-flight не дольше `drainTimeoutMs`;
3. если не успели — возвращает свои `reserved` в `queued` с backoff
   (`attempts` уже увеличен) и закрывает SQLite;
4. `ack`/`nack` после закрытия — no-op.

`close()` идемпотентен. `stats()` после `close()` бросает «очередь закрыта».
При жёстком kill шаги 3–4 не выполняются: задача вернётся по
`reserved_until` после рестарта. В обоих случаях возможен повторный запуск
задачи, которую handler уже успел выполнить, — это осознанный at-least-once.
Не вызывайте `close()` из handler-а: он будет ждать этот же handler.

## TTL и очистка

- Успешные задачи удаляются на `ack`, живая таблица не растёт.
- DLQ чистится при старте и раз в час при claim по `failedTtlMs`.
- Просроченные `reserved` разбираются перед каждым claim (до 100 за раз).
- `stats().queued` включает отложенные задачи (`available_at` в будущем).

## attempts и DLQ-инспекция

`task.attempts` — номер доставки, 1-based (`claim` инкрементирует счётчик).
`queue.dlqList({ limit, cursor })` отдаёт `{ entries, nextCursor? }` с
`payload`, `attempts`, `reason`, `failedAt`; `reason` — ошибка handler-а или
`visibility-timeout` при истечении окна. Нераспарсенный payload возвращается
строкой.

> `payload` и `reason` могут содержать ПДн: сообщение ошибки не ограничено по
> длине. Не отдавайте их наружу без редактирования.

`queue.dlqRequeue(id)` клонирует запись через `enqueue` и возвращает
`{ taskId }`; оригинал остаётся. Клон начинает `attempts` с 1; requeue не
идемпотентен. Нераспарсенный payload — `CannotRequeueError` (`raw_payload`),
отсутствующий id — `DlqNotFoundError` (`dlq_not_found`).

## Ограничения

- **At-least-once, не exactly-once**: дубли после падения воркера, истечения
  visibility timeout и shutdown-release. Идемпотентность — на бизнес-ключе в
  приложении, не в очереди.
- **Нет heartbeat**: handler дольше `visibilityTimeoutMs` может быть взят
  повторно. Heartbeat — кандидат на будущее для долгих/LLM-задач.
- **Один writer**: высокая конкурентность упирается в `busy_timeout`;
  `node:sqlite` синхронный, большие payload-ы блокируют event loop.
- **Polling, не push**: `update_hook` не будит чужие соединения, поэтому
  кросс-процессного wakeup нет; задержка — до `pollIntervalMs` (100 мс).
- **FIFO не гарантирован**: retry/backoff и конкурентные воркеры меняют
  порядок. Очередь не заменяет scheduler/cron.
- **Один `consume` на инстанс**: второй потребитель — ошибка.

## Worker через CLI

Готовый воркер — `angarika queue:work` из `@angarika/cli`: CLI читает
`queue` из `angarika.config.ts`, резолвит `@angarika/sqlite` из проекта,
создаёт очередь и вызывает `consume`. Конфиг и handler описаны в
[`cli.md`](cli.md#queuework).

```ini
# /etc/systemd/system/angarika-queue-worker.service
[Unit]
Description=Angarika queue worker
Documentation=https://github.com/perelyaev/angarika
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=angarika
Group=angarika
WorkingDirectory=/srv/angarika/backend
ExecStart=/opt/node24/bin/node node_modules/@angarika/cli/dist/bin.js queue:work
Environment=NODE_ENV=production
EnvironmentFile=-/etc/angarika/queue.env

# SIGTERM → CLI делает close() и ждёт in-flight до queue.drainTimeoutMs.
# TimeoutStopSec должен быть >= drainTimeoutMs (с запасом):
# drainTimeoutMs=10000 → TimeoutStopSec=30.
TimeoutStopSec=30
KillSignal=SIGTERM

# Падение/рестарт — штатный путь для at-least-once: задачи вернутся по
# reserved_until или после release в close().
Restart=on-failure
RestartSec=2

NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ReadWritePaths=/srv/angarika/backend/data

[Install]
WantedBy=multi-user.target
```

- `WorkingDirectory` обязателен: CLI ищет `angarika.config.ts` и
  `node_modules` от рабочего каталога проекта.
- Первый SIGTERM/SIGINT — graceful drain и exit `0`; повторный сигнал —
  немедленный exit `130` (не ждите его: systemd при `TimeoutStopSec` пришлёт
  SIGKILL).
- Не ставьте `Restart=always`: штатный `exit 0` после drain не должен
  перезапускать воркер; `on-failure` покрывает падения.
- `ReadWritePaths` — каталог с файлом `queue.filename` (в примере `data/`),
  иначе `ProtectSystem=strict` не даст SQLite писать.
