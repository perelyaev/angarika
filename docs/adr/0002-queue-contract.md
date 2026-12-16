# ADR 0002: контракт-сьют очереди

Статус: принято в 1.10.

## Контекст

`QueuePort` описывает только `enqueue` / `consume` / `close`. Адаптеры имеют
разную семантику: memory — at-most-once, SQLite — at-least-once с retry,
visibility и DLQ. До 1.10 эти гарантии жили в дизайн-доке и не проверялись
кодом.

## Решение

Добавить `@angarika/testing` два параметризованных сьюта:

- `describeQueuePortContract(factory)` — общий уровень: доставка, payload,
  `onError`, `close` с in-flight. Без часов и без знания адаптера.
- `describeAtLeastOnceQueueContract(harness)` — SQLite-уровень: visibility,
  возврат задачи после «зависшего» handler, retry, DLQ, `delayMs`.
  Требует инжектируемые часы и `stats()`.

Правила:

- API остаётся handler-based: успех handler — неявный ack, исключение — неявный
  nack. Явных `take`/`ack`/`nack` в 1.10 нет.
- `consume()` резолвится после `close()`; тесты не ждут его до закрытия.
- `close()` без опций, `drainTimeoutMs` задаётся при создании.
- Время — только через `now`/`clock`; после движения часов тест ждёт реальный
  тик `pollIntervalMs`.
- `stats()` — расширение адаптера: `{ queued, reserved, dead }`; DLQ-инспекция
  payload/attempts/reason в контракт 1.10 не входит.
- Backoff не является контрактом: проверяется факт повторной доставки, не
  задержка.
- Сьюты используют module-level `clock` и предполагают **последовательный**
  запуск тестов одного файла; конкурентный запуск не поддерживается.

## Последствия

- memory проходит базовый сьют, SQLite — оба.
- Новый драйвер (например, Postgres) обязан пройти оба уровня или явно
  заявить другой профиль доставки.
- `QueueTask.attempts` остаётся вне порта; при добавлении вернётся тест
  монотонности.
