# Платежи

`@angarika/payments` — контракт `PaymentProvider` и memory-провайдер.
Закрытый union статусов: `pending`, `awaiting_capture`, `succeeded`,
`failed`, `canceled`. Неизвестный статус провайдера становится `pending`,
сырые данные лежат только в `raw`.

- `amount` — целое > 0 в минорных единицах ISO 4217 (для JPY — йены);
- `idempotencyKey` обязателен и повторно возвращает тот же платёж;
- вебхук: HMAC-SHA256 по сырому телу, заголовок `x-payment-signature`;
- handler идемпотентен по `event.id`, затем `queue.enqueue('payment.event', event)`;
- без провайдера — `503 payments_unavailable`;
- ЮKassa: `Idempotence-Key` из `idempotencyKey`, сырой ответ в `raw`.

Подпись не считается по `JSON.stringify(JSON.parse(body))` — только по
исходным байтам. IP-фильтрация кабинета — слой маршрута, не контракт.
