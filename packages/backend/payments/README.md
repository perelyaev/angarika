# @angarika/payments

`PaymentProvider`: создание платежа, статус и вебхуки. Закрытый статус
`pending | awaiting_capture | succeeded | failed | canceled`; провайдерский
ответ — только в `raw`.

```ts
const payments = createMemoryPaymentProvider({ secret: 'dev' });
const payment = await payments.createPayment({
  amount: 125_000, // минорные единицы ISO 4217
  currency: 'RUB',
  description: 'Бронь',
  returnUrl: '/return',
  idempotencyKey: 'order-1',
});
```

Вебхуки проверяют HMAC-SHA256 по **сырому телу** (`x-payment-signature`) и
дедуплицируются по `event.id` перед `queue.enqueue('payment.event', event)`.
Подпись считается по байтам тела, не по повторно сериализованному JSON.

Если в кабинете ЮKassa доступна только IP-фильтрация, она настраивается на
маршруте/прокси, а не в контракте.

Без провайдера `requirePaymentProvider(undefined)` бросает
`HttpError(503, 'payments_unavailable')`.
