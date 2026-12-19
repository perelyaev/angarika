# Платежи

`@angarika/payments` — контракт `PaymentProvider` и memory-провайдер.
Закрытый union статусов: `pending`, `awaiting_capture`, `succeeded`,
`failed`, `canceled`. Неизвестный статус провайдера становится `pending`,
сырые данные лежат только в `raw`.

- `amount` — целое > 0 в минорных единицах ISO 4217 (для JPY — йены);
- `idempotencyKey` обязателен и повторно возвращает тот же платёж;
- `webhookSecret` обязателен и не короче 16 символов; memory-провайдер без
  явного секрета генерирует случайный на экземпляр (геттер `secret`);
- вебхук: HMAC-SHA256 по сырому телу, заголовок `x-payment-signature`
  (для реального конверта ЮKassa без HMAC — см. ниже);
- дедуп по `event.id` на входе — best-effort; корректность — durable
  `PaymentEventConsumer.apply` с `UNIQUE(event_id)`;
- без провайдера — `503 payments_unavailable`;
- ЮKassa: `Idempotence-Key` из `idempotencyKey`, сырой ответ в `raw`.
- `PaymentEvent` несёт `amount`, `currency`, `metadata` (если есть); ЮKassa
  после разбора вебхука перечитывает платёж через `getPayment` — событие
  считается подсказкой, а не истиной.

ЮKassa `handleWebhook` принимает два формата: нормализованное тело с
`x-payment-signature` и реальный конверт уведомления
`{type:"notification", event:"payment.*", object:{id,...}}` без подписи.
Для реальных уведомлений обязательна IP-фильтрация на маршруте/прокси;
истина — ответ `getPayment`: сумма, валюта, метаданные и статус берутся
только из API. Если проверенный статус расходится с типом из вебхука (в том
числе на HMAC-пути), id события строится от проверенного статуса API —
`<paymentId>:<event.type>`; при совпадении сохраняется исходный id
подписанного события. Поэтому смена статуса не дедуплицируется старым id. Если
`getPayment` вернул 404, событие не создаётся: ответ `200 ignored` без
enqueue (неподписанный тип из вебхука не попадает в очередь).

HTTP-вызовы к API ЮKassa ограничены `timeoutMs` (по умолчанию 30 000 мс;
нецелое или `<= 0` → `RangeError`): зависший `fetch`/чтение тела обрывается
ошибкой `ЮKassa <path>: timeout <ms>мс`. Неуспешный HTTP-ответ сохраняет
полное тело в `YooKassaHttpError.body` (в `message` — статус и сниппет до 200
символов).

Тело вебхука читается как сырые байты до парсинга и не модифицируется.
Вебхук-маршрут публичный: для HMAC аутентификация — подпись, для реального
конверта ЮKassa — IP-фильтр и `getPayment`; session-middleware не
используется. Ошибки: `invalid_signature` → 403, `malformed_webhook` → 400,
сбой применения → 500.

Дедуп на входе — best-effort. Корректность даёт `PaymentEventConsumer.apply`:
таблица приложения с `UNIQUE(event_id)`, конфликт → `duplicate`. Пакет не
зависит от StoragePort; контракт-тест проверяет последовательный путь,
параллельные apply и retry после падения.

`createPaymentEventHandler(queue, maxSeen = 1000)` — deprecated-алиас:
его `Set` id ограничен FIFO-ёмкостью (по умолчанию 1000, нецелый или `< 1`
→ `RangeError`). После вытеснения старый id может быть обработан повторно;
это только best-effort и не заменяет durable-идемпотентность consumer.

Контракт-сьют `describePaymentEventConsumerContract` вынесен в опциональный
subpath `@angarika/payments/testing` (vitest — optional peer); основной импорт
`@angarika/payments` не зависит от vitest.

Маршрут:

```ts
app.post('/payments/webhook', {
  handler: createPaymentWebhookRoute(provider, { queue }),
  rawBody: true, // ядро не парсит тело
});
```

`rawBody: true` обязателен: без него ядро распарсит JSON до проверки подписи.
Неизвестный тип события принимается как `200 {ok:true,ignored:true}` и не
попадает в очередь.

`queue` или `onEvent` обязателен для события: `200` отдаётся только после
успешного durable-приёма; ошибка enqueue → `500`, а не потеря события.
Без настроенного приёмника событие тоже даёт `500`.

Маршрут читает `arrayBuffer()` (fallback — UTF-8 text) и передаёт все
заголовки; HMAC считается по исходным байтам.
Транспорт обязан отдать заголовки через `headersEntries()` или `headers.entries()`;
иначе подпись проверить нечем и endpoint ответит 403.

Подпись не считается по `JSON.stringify(JSON.parse(body))` — только по
исходным байтам. IP-фильтрация кабинета — слой маршрута, не контракт.
