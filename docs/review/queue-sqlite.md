# Ревью: @angarika/queue-sqlite

- **Версия:** 1.7.1 (в релиз 1.8.0; пакет ещё не опубликован)
- **Каталог:** `packages/backend/queue-sqlite`
- **Пакет опубликован:** нет, первый релиз — 1.8.0

## 1. Назначение

Durable `QueuePort` на `node:sqlite`: at-least-once, visibility timeout,
retry/backoff, DLQ, graceful shutdown, несколько воркеров-процессов на одном
файле. In-memory `@angarika/queue` остаётся для тестов и at-most-once сценариев.

## 2. Публичный API

- `createSqliteQueue(options): SqliteQueue`
- `SqliteQueue` (`QueuePort` + `stats()`)
- `SqliteQueueOptions`, `SqliteQueueStats`
- `enqueue(name, payload, { delayMs })`, `consume(handler, { onError })`,
  `stats()`, `close()`

## 3. Зависимости и границы

- Runtime: `@angarika/core` (типы `QueuePort`), `@angarika/migrations`
  (раннер), `@angarika/storage-sqlite` (`SqliteMigrationStore`), `node:sqlite`.
- Package dependencies: `@angarika/core`, `@angarika/migrations`,
  `@angarika/storage-sqlite`.
- Peer: нет. Внешнего брокера нет; `better-sqlite3` не используется.
- Схема — внутренняя миграция `001_queue_schema`; ad-hoc DDL в runtime нет.

## 4. Что смотреть в коде

- Claim: `BEGIN IMMEDIATE` + `UPDATE ... WHERE id IN (SELECT ... LIMIT ?) AND
status='queued' RETURNING ...`; второй воркер ждёт на `busy_timeout`.
- Просроченные `reserved`: возврат в `queued` или DLQ при исчерпанных
  `attempts`; разбор не более 100 за claim.
- Retry/DLQ: `attempts` растёт на claim; backoff `min(1000 * 2^attempts +
jitter, 60_000)`; DLQ и удаление job — одна транзакция.
- Shutdown: drain до `drainTimeoutMs`, release своих `reserved` с backoff,
  `ack`/`nack` после close — no-op, `close()` идемпотентен.
- Гонка ack/DLQ при истёкшем visibility: `reserved_by`/`status` guard.
- WAL, `synchronous=NORMAL`, `busy_timeout`; миграция на свежем файле
  повторяется при проигранной межпроцессной гонке.
- JSON payload: `undefined`/функции/`BigInt` — `TypeError`.
- TTL DLQ при старте и раз в час; `stats()` по имени очереди.

## 5. Риски и известные ограничения

- At-least-once: дубли после падения, истечения visibility, shutdown-release;
  идемпотентность — на бизнес-ключе приложения.
- Нет heartbeat в 1.8.2: handler дольше `visibilityTimeoutMs` будет взят
  повторно.
- Один SQLite writer; `node:sqlite` синхронный — большие payload-ы блокируют
  event loop.
- Polling без кросс-процессного wakeup: задержка до `pollIntervalMs`.
- FIFO не гарантирован; `:memory:` не поддерживается; `stats()` после
  `close()` бросает.
- При жёстком kill release не выполняется — задача вернётся по
  `reserved_until`.

## 6. Файлы в ревью

Исходники (4):

- `src/index.ts`
- `src/migrations.ts`
- `src/sqlite-queue.ts`
- `src/sqlite-queue.test.ts`

Тесты (1):

- `src/sqlite-queue.test.ts` (12 сценариев: claim/воркеры, visibility,
  ack-idempotent, delay, retry→DLQ, stats, shutdown/drain/release, TTL,
  валидация).

## 7. Как проверить

```bash
pnpm --filter @angarika/queue-sqlite build
pnpm --filter @angarika/queue-sqlite typecheck
pnpm --filter @angarika/queue-sqlite test
```

## 8. Чек-лист ревьюера

- [ ] Публичный API соответствует README и semver 1.x
- [ ] `BEGIN IMMEDIATE` и `status='queued'` guard не дают двум воркерам взять
      одну задачу
- [ ] Retry/DLQ и release идут в транзакции; после close нет «воскрешения»
- [ ] Visibility/backoff используют инжектированный `now`, тесты без sleep
- [ ] Ошибки и границы (пустые входы, лимиты, таймауты, JSON) покрыты тестами
- [ ] Нет секретов/сырых путей в логах и метриках
- [ ] Документация и примеры не расходятся с кодом
- [ ] Нет скрытых breaking-изменений относительно `QueuePort` 1.7.1

## 9. Вердикт

`pending` — заполняется ревьюером: approve / changes requested / block, с
ссылками на строки.
