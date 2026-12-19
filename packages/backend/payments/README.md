# @angarika/payments

`PaymentProvider`: создание платежа, статус и вебхуки. Закрытый статус
`pending | awaiting_capture | succeeded | failed | canceled`; провайдерский
ответ — только в `raw`.

```ts
const payments = createMemoryPaymentProvider({ secret: 'dev-webhook-secret-16+' });
const payment = await payments.createPayment({
  amount: 125_000, // минорные единицы ISO 4217
  currency: 'RUB',
  description: 'Бронь',
  returnUrl: '/return',
  idempotencyKey: 'order-1',
});
```

Вебхуки проверяют HMAC-SHA256 по **сырому телу** (`x-payment-signature`).
Дедуп по `event.id` на входе — best-effort; корректность даёт
`PaymentEventConsumer.apply` с `UNIQUE(event_id)` у приложения.
Подпись считается по байтам тела, не по повторно сериализованному JSON.

Для ЮKassa поддержан реальный конверт уведомления
`{type:"notification", event, object}` без HMAC: истина перечитывается через
`getPayment`, обязательна IP-фильтрация на маршруте. 404 от `getPayment`
даёт `ignored` (200 без enqueue), а не событие с непроверенным типом;
id события строится от проверенного статуса API; на HMAC-пути id также
меняется при расхождении статуса API с типом вебхука.

HTTP-вызовы ЮKassa ограничены `timeoutMs` (по умолчанию 30 000 мс; ошибка
содержит путь и лимит). Неуспешный HTTP-ответ сохраняет полное тело в
`YooKassaHttpError.body`. Deprecated `createPaymentEventHandler(queue,
maxSeen = 1000)` держит `Set` id в границах FIFO-ёмкости; после вытеснения
возможен повтор — корректность даёт только `PaymentEventConsumer`.

ЮKassa `Idempotence-Key` передаётся в нижнем регистре (`idempotence-key`) —
HTTP-заголовки регистронезависимы; в спеке провайдера имя в нижнем регистре.

Если в кабинете ЮKassa доступна только IP-фильтрация, она настраивается на
маршруте/прокси, а не в контракте.

Корневой `requirePaymentProvider(undefined)` не зависит от ядра и бросает
`PaymentUnavailableError` с `status: 503` и `code: 'payments_unavailable'`.
Для Angarika HTTP-привязки используйте
`requirePaymentProvider` из `@angarika/payments/http` — он бросает
`HttpError(503, 'payments_unavailable')`. Корневой `createPaymentWebhookRoute`
использует структурный контекст запроса: runtime-импорта и type-импорта ядра
в корне нет; HTTP-привязка с HttpError живёт в `./http`.

```ts
import { createPaymentWebhookFeature } from '@angarika/payments/http';

app.mount(createPaymentWebhookFeature(), { provider, queue });
```

`createPaymentWebhookFeature` — тонкая feature-привязка: один POST-маршрут
`/payments/webhook` с `rawBody: true`; lifecycle и владения queue у неё нет.

Вебхук принимает `{ queue }` или `{ onEvent }`: 200 отдаётся только после
durable-сохранения события; без приёмника или при ошибке enqueue — 500.

Вебхук-секрет обязателен (минимум 16 символов); без явного секрета
memory-провайдер генерирует случайный на экземпляр (`provider.secret`).

Контракт-сьют потребителя: `@angarika/payments/testing` (vitest — optional
peer); основной импорт пакета vitest не требует.
