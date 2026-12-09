# 1.8.2 — дизайн `@angarika/queue-sqlite`

Цель: durable `QueuePort` для single-node. At-least-once, SQLite WAL,
несколько воркеров-процессов на одном файле. Не реализовано — сначала ревью.

## Схема

```sql
CREATE TABLE queue_jobs (
  id            TEXT PRIMARY KEY,
  queue         TEXT NOT NULL,
  name          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('queued','reserved')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL,
  available_at  INTEGER NOT NULL,
  reserved_until INTEGER,
  reserved_by   TEXT,
  last_error    TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX queue_jobs_claim ON queue_jobs(queue, status, available_at);
CREATE INDEX queue_jobs_visibility ON queue_jobs(status, reserved_until);

CREATE TABLE queue_dead_letters (
  id          TEXT PRIMARY KEY,
  queue       TEXT NOT NULL,
  name        TEXT NOT NULL,
  payload     TEXT NOT NULL,
  attempts    INTEGER NOT NULL,
  error       TEXT,
  failed_at   INTEGER NOT NULL
);
```

`ack` удаляет job; `nack`/ошибка возвращает в `queued` с backoff; после
`max_attempts` — перенос в DLQ в той же транзакции. Отдельная таблица DLQ даёт
ручной разбор без смешивания с живой очередью.

## Claim

```sql
BEGIN IMMEDIATE;
SELECT id FROM queue_jobs
 WHERE queue = ? AND status = 'queued' AND available_at <= ?
 ORDER BY available_at, id LIMIT ?;
UPDATE queue_jobs
   SET status = 'reserved', attempts = attempts + 1,
       reserved_until = ?, reserved_by = ?, updated_at = ?
 WHERE id IN (...) AND status = 'queued';
COMMIT;
```

`PRAGMA journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`.
`BEGIN IMMEDIATE` — единственная защита от двух воркеров, взявших одну задачу;
`busy_timeout` — чтобы второй ждал, а не падал с `SQLITE_BUSY`.
Перед claim также возвращаем просроченные `reserved` в `queued`.

## Visibility timeout

**Фиксированное окно** `visibilityTimeoutMs` (по умолчанию 5 минут), без
heartbeat в 1.8.2. Задача дольше окна может быть взята повторно — это
at-least-once, обработчик обязан быть идемпотентным по бизнес-ключу.
Heartbeat — кандидат 1.9 для LLM/долгих задач; в 1.8.2 ограничение
документируется.

## Retry / DLQ

- attempts инкрементируется **на claim**, не на завершении;
- ошибка → `available_at = now + min(base * 2^attempts + jitter, cap)`;
- `attempts >= max_attempts` → `queue_dead_letters`, job удаляется;
- `ack` и повторный `ack` идемпотентны (delete by id);
- lost worker: `reserved_until` истекает, задача возвращается после рестарта.

## TTL / очистка

- успешные задачи удаляются на `ack` — таблица не растёт;
- DLQ: `failedTtlMs` (по умолчанию 30 дней), cleanup при старте и раз в час;
- просроченные `reserved` — cleanup перед claim и периодически.

## Shutdown

`close()`:
1. останавливает claim (poller);
2. ждёт in-flight не дольше `drainTimeoutMs`;
3. если не успели — возвращает свои `reserved` в `queued` (attempts уже
   увеличен, backoff применяется);
4. закрывает consumer и SQLite handle.

При жёстком kill шаги 3–4 не выполняются: задача вернётся по
`reserved_until` после рестарта. DB не теряется, WAL переживает процесс.

## API

`createSqliteQueue({ filename, queue?, visibilityTimeoutMs?, maxAttempts?,
pollIntervalMs?, batchSize?, drainTimeoutMs?, failedTtlMs?, busyTimeoutMs? })`
реализует существующий `QueuePort` (`enqueue`, `consume`, `close`).
`consume` делает reserve → handler → ack/nack; `onError` получает ошибку
после решения о retry/DLQ.

## Идемпотентность и ограничения

- at-least-once: дубли возможны после падения воркера/истечения окна;
- дедупликация — на бизнес-ключе в payload/БД приложения, не в очереди;
- один SQLite writer: высокая конкурентность упирается в `busy_timeout`;
- polling 50–200 мс с jitter; cross-process `update_hook` не будит чужие
  соединения, поэтому event-based wakeup не обещаем;
- очередь не заменяет scheduler/cron и не гарантирует exactly-once.

## Тесты до релиза

- два воркера не берут одну задачу (BUSY/транзакция);
- kill после reserve → задача возвращается и выполняется;
- повторный ack идемпотентен;
- ошибка → backoff → DLQ после maxAttempts;
- shutdown с in-flight: release + рестарт → выполнение;
- TTL чистит DLQ, не трогает queued;
- пустая очередь не создаёт файл в read-only режиме (если применимо).

## Уточнения после design-review

- isibilityTimeoutMs — опция с дефолтом 300000, не хардкод.
- nqueue(name, payload, { delayMs }) поддержан: vailable_at = now + delayMs;
  задержка и backoff — одна колонка vailable_at.
- Порядок доставки не гарантирован: retry/backoff и конкурентные воркеры
  ломают FIFO.
- Таблицы создаются через @angarika/migrations (внутренняя миграция),
  не ad-hoc CREATE TABLE IF NOT EXISTS.
- stats() — точка наблюдаемости: pending/reserved/dead counts.
- Shutdown-release гонка: если handler завершится после drainTimeout,
  задача уже в queued и может выполниться повторно; ack после close — no-op.
  Это осознанный at-least-once, тест обязателен.

