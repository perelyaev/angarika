# ADR 0006: офлайн-очередь мутаций (уровень Б)

Статус: принято в 1.17.

## Решение

- Отдельный контракт `OfflineQueue` в `@angarika/pwa`, не `QueuePort`.
  Серверный порт с visibility/DLQ не подходит браузерной IndexedDB-очереди.
- Очередь — opt-in: `openOfflineQueue()`; при отсутствии IndexedDB возвращает
  `null`, сайт остаётся на уровне А.
- Записи: `{ id, seq, method, url, headers, body, bodyHash, requestId,
idempotencyKey, dedupeKey, attempts, status, reason, statusCode,
responseBody, needsAuth, nextAttemptAt, enqueuedAt }`. Порядок — `seq`,
  выдаваемый в той же транзакции, что и вставка.
- `idempotencyKey` уходит заголовком `Idempotency-Key` (имя настраивается
  `idempotencyHeader`, по умолчанию `idempotency-key`). Если ключ не передан,
  им становится `requestId`. Клиентский дедуп — по
  `(scope, method, url, idempotencyKey)` через уникальный индекс `dedupeKey`
  (IndexedDB) / map (memory); повторный `enqueue` с тем же ключом и телом
  возвращает существующую запись (включая `sent`/`failed`). Другое тело —
  `TypeError`. Двойной клик дедуплицируется только при явном ключе: авто-ключ
  уникален для каждого enqueue. Lazy-совместимость 1.18.0 удалена после
  1.19: IndexedDB `DB_VERSION = 4` при открытой v3 один раз пересчитывает
  `scope`/`dedupeKey`/`bodyHash` всех записей; legacy `sent` без `bodyHash`
  (тело уже потеряно) удаляется как терминальная запись; после этого тот же
  `(scope, method, url, idempotencyKey)` можно enqueue повторно — защита
  от дубля остаётся на серверном `Idempotency-Key`. Runtime `add` ищет только
  новый `dedupeKey`.
- `requestId` — маска ядра `[A-Za-z0-9._-]{8,128}`; константа сверяется
  тестом с `@angarika/core`.
- Deny-list заголовков: `authorization`, `cookie`, `proxy-authorization`,
  `set-cookie` + `blockedHeaders`. Сравнение в lowercase. Заблокированные
  заголовки не сохраняются; запись получает `needsAuth: true`.
  `authHeaders()` или `retry(id, { headers })` передают свежий токен; такие
  заголовки используются для одной отправки и не сохраняются. Deny-list —
  политика хранения, не запрет отправки.
- Классификация: 2xx → sent; network/5xx/408/429 → retry с backoff (cap 30 с,
  джиттер, Retry-After секунды/HTTP-дата); явный `Retry-After` не срезается
  cap-ом — cap только для собственного экспоненциального backoff; прочие
  4xx → failed сразу;
  401/403 → unauthorized; 409 → conflict. После `maxAttempts` → failed.
- `replay()` последовательный, по одному; не ждёт backoff-задержек.
  Web Locks (`ifAvailable: true`) + отложенная повторная попытка взять лок;
  fallback — claim-запись в IndexedDB (TTL 30 с, heartbeat 5 с). Replay
  работает только в окне; SW лок не имеет.
- `retry(id, { headers })` берёт тот же лок с ожиданием (не `ifAvailable`),
  поэтому ручной ретрай сериализуется после текущего `replay()` и не
  инвертирует порядок `seq`. Заголовки из `retry` используются для одной
  отправки и не сохраняются.
- `ReplayResult` — `{ processed, sent, failed, skipped }`; skipped включает
  needsAuth, backoff и записи, оставшиеся pending после retry.
- `replay()` не выбрасывает наружу ошибки store: вызывает `onError` (если
  задан) и возвращает частичный результат; записи остаются pending.
- Заголовки `x-request-id` и `Idempotency-Key` (включая настраиваемое имя)
  зарезервированы: на enqueue вырезаются из входа и не сохраняются.
- `fetch` идёт с `redirect: 'manual'`; `3xx`/`opaqueredirect` — `failed`
  с причиной `redirect` (у `opaqueredirect` — `unauthorized`), а не `sent`.
- Дефолтный `idempotencyKey` — `requestId`; тело участвует в проверке дедупа
  через `bodyHash` (расхождение → `TypeError`); после `sent` тело очищается,
  хэш остаётся. Failed-запись возвращается как есть.
- `replay` — барьер по `seq` по умолчанию, `continueOnFailures` — opt-in.
  `authHeaders()` даёт заголовки на момент отправки; `requestTimeoutMs`,
  `lockWaitMs`, `retentionMs` ограничивают ожидание и хранение.
- `scope`, `get`, `list`, `clear`, `discard`; `get/discard/retry/clear` ограничены
  текущим scope; sent-тело очищается; статусный индекс и best-effort
  `storage.persist()`. `failed` видны до `retentionMs` (7 дней), затем
  удаляются.
