# ADR 0004: PaymentProvider

Статус: принято в 1.14.

## Решение

- Контракт runtime-neutral: `handleWebhook(rawBody, headers)`, без
  `Request`/`IncomingMessage`.
- Статусы закрыты: `pending | awaiting_capture | succeeded | failed | canceled`.
  Неизвестный провайдерский статус → `pending`; сырьё — только `raw`.
- `amount` — целое > 0 в минорных единицах ISO 4217, без `decimals`.
- `idempotencyKey` обязателен для `createPayment`.
- `webhookSecret` обязателен и не короче 16 символов; memory-провайдер без
  явного секрета генерирует случайный на экземпляр.
- `PaymentEvent` расширен `amount/currency/metadata`; ЮKassa перечитывает
  платёж через `getPayment` после вебхука.
- ЮKassa принимает реальный конверт `notification` без HMAC-подписи и
  нормализованное тело с `x-payment-signature`; для реального конверта
  нужна IP-фильтрация на маршруте. При 404 от `getPayment` событие
  не создаётся (`ignored`, 200 без enqueue): неподписанный тип из вебхука
  не должен попадать в очередь. Для реального конверта id события строится
  от проверенного статуса API; на HMAC-пути при расхождении verified-статуса
  с типом вебхука id также строится от проверенного статуса, при совпадении
  сохраняется id подписанного события. Поля вебхука в событие не протекают.
- HTTP-вызовы ЮKassa имеют таймаут `timeoutMs` (30 000 мс по умолчанию);
  таймаут даёт ошибку с путём и лимитом, HTTP-ошибка сохраняет полное тело
  ответа в `YooKassaHttpError.body`.
- Обычный вебхук проверяет HMAC-SHA256 по сырому телу; секрет живёт в
  конфиге провайдера. Исключение — реальный конверт ЮKassa без HMAC:
  доверие только через `getPayment` + IP-фильтр.
- Событие кладётся в `QueuePort`; дедуп на входе — best-effort, корректность
  обеспечивает durable-идемпотентность потребителя (см. 1.14.1).
  Deprecated `createPaymentEventHandler(queue, maxSeen = 1000)` хранит id в
  ограниченном FIFO-`Set`; вытесненный id может прийти повторно.
- Без провайдера — `503 payments_unavailable`.
- Capability-ссылки «оплатить документ» — слой выше, в провайдер не входят.

Контракт-сьют `PaymentEventConsumer` импортируется из `@angarika/payments/testing`
(vitest — optional peer); основной `@angarika/payments` его не реэкспортирует.

## Границы и идемпотентность (1.14.1)

- Webhook-маршрут публичный: для HMAC auth — подпись, для реального
  ЮKassa — IP-фильтр и `getPayment`; session-middleware на него не
  навешивается; `invalid_signature` → 403, `malformed_webhook` → 400,
  остальное → 500.
- Тело читается как сырые байты до любого парсинга; HMAC считается по ним.
- Дедуп на входе (`enqueue`) — best-effort оптимизация. Корректность —
  durable-идемпотентность потребителя: `PaymentEventConsumer.apply` с
  `UNIQUE(event_id)` и маппингом конфликта в `duplicate`. Пакет не тянет
  StoragePort; контракт-тест проверяет последовательность, гонку и retry.
- Memory-провайдер не имеет `succeed()/fail()`: статус меняется только
  подписанным вебхуком. HTTP-эндпоинт — `createPaymentWebhookEndpoint`.
- Подписанный вебхук с неизвестным памяти paymentId возвращается как событие
  без изменения статуса (200), а не бросает неконтрактный `Error`.
- ЮKassa-скелет поддерживает только RUB и не сверен с живым API.
- `handleWebhook` возвращает `PaymentWebhookResult`: известный тип — `event`,
  неизвестный — `ignored` (200, без enqueue). Это breaking return type в 1.15;
  миграция: читать `result.kind`.
- Маршрут регистрируется с `rawBody: true`; ядро не парсит тело, иначе HMAC
  считается по пере-сериализованному JSON.
- Endpoint/route принимают `queue` или `onEvent`; 200 — только после
  успешного durable-приёма события; ошибка → 500.
- Маршрут передаёт в endpoint все заголовки запроса, а тело читает через
  `arrayBuffer()` (fallback — text+UTF-8) — HMAC считается по исходным байтам.
- Durable consumer проверен рестартом: новый `queue` и consumer на том же
  SQLite-файле дают `duplicate`, запись `payment_events` остаётся одна.
