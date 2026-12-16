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
- `QueueTask.attempts` — номер доставки, 1-based. Memory всегда отдаёт `1`,
  SQLite — значение claim-а. В 1.x поле опционально для структурной
  совместимости; at-least-once адаптеры обязаны его выставлять.
- DLQ-инспекция — расширение SQLite, не `QueuePort`:
  `dlqList({ limit, cursor })` возвращает `{ entries, nextCursor? }`.
  `reason` — причина попадания в DLQ: ошибка handler-а или `visibility-timeout`
  при истечении окна (legacy-строки `visibility timeout: …` нормализуются);
  `payload` парсится из JSON, нераспарсенный отдаётся строкой. Cursor —
  base64url от `(failed_at, id)`, порядок `failed_at DESC, id DESC`.
  Requeue из DLQ в 1.11 не входит.

## 1.12: requeue из DLQ

`SqliteQueue.dlqRequeue(id)` создаёт клон через обычный `enqueue` и возвращает
`{ taskId }`. Оригинальная DLQ-запись остаётся журналом; клон начинает
`attempts` с 1. `taskId` — единственная связь клона с исходником: скрытых
маркеров в payload нет, это пользовательские данные. Requeue **не
идемпотентен**: повторный вызов создаёт второй клон. Нераспарсенный payload
даёт `CannotRequeueError` (`raw_payload`), отсутствующий/TTL-удалённый id —
`DlqNotFoundError` (`dlq_not_found`). Lineage и счётчик requeue — отдельная
миграция 1.13.

## Последствия

- memory проходит базовый сьют, SQLite — оба.
- Новый драйвер (например, Postgres) обязан пройти оба уровня или явно
  заявить другой профиль доставки.
- `QueueTask.attempts` добавлен в 1.11 и проверяется тестом монотонности
  по claim; DLQ-инспекция реализована как расширение SQLite.
