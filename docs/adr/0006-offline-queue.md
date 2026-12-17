# ADR 0006: офлайн-очередь мутаций (уровень Б)

Статус: принято в 1.17.

## Решение

- Отдельный контракт `OfflineQueue` в `@angarika/pwa`, не `QueuePort`.
  Серверный порт с visibility/DLQ не подходит браузерной IndexedDB-очереди.
- Очередь — opt-in: `openOfflineQueue()`; при отсутствии IndexedDB возвращает
  `null`, сайт остаётся на уровне А.
- Записи: `{ id, seq, method, url, headers, body, requestId, idempotencyKey,
attempts, status, reason, statusCode, responseBody, needsAuth,
nextAttemptAt, enqueuedAt }`. Порядок — `seq`, выдаваемый в той же
  транзакции, что и вставка.
- `requestId` — маска ядра `[A-Za-z0-9._-]{8,128}`; константа сверяется
  тестом с `@angarika/core`.
- Deny-list заголовков: `authorization`, `cookie`, `proxy-authorization`,
  `set-cookie` + `blockedHeaders`. Сравнение в lowercase. Заблокированные
  заголовки не сохраняются; запись получает `needsAuth: true`.
  `retry(id, { headers })` — единственный путь передать свежий токен; такие
  заголовки используются для одной отправки и не сохраняются. Deny-list —
  политика хранения, не запрет отправки.
- Классификация: 2xx → sent; network/5xx/408/429 → retry с backoff (cap 30 с,
  джиттер, Retry-After секунды/HTTP-дата); прочие 4xx → failed сразу;
  401/403 → unauthorized; 409 → conflict. После `maxAttempts` → failed.
- `replay()` последовательный, по одному; не ждёт backoff-задержек.
  Web Locks (`ifAvailable: true`) + отложенная повторная попытка взять лок;
  fallback — claim-запись в IndexedDB (TTL 30 с, heartbeat 5 с). Replay
  работает только в окне; SW лок не имеет.
- `ReplayResult` — `{ processed, sent, failed, skipped }`; skipped включает
  needsAuth, backoff и записи, оставшиеся pending после retry.
