# @angarika/billing

Отдельный продуктовый слой над `@angarika/payments`: счета, попытки оплаты,
append-only ledger и надёжные эффекты через SQLite inbox/outbox.

Статус: реализованы [ADR 0007](../../../docs/adr/0007-billing.md), миграция
`002_billing_schema`, `createBilling`, inbox-консьюмер и `pollOutbox`.

```ts
import { MigrationRunner } from '@angarika/migrations';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';
import { billingSchemaMigration } from '@angarika/billing';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
await new MigrationRunner({ store, migrations: [billingSchemaMigration] }).migrate();
```

```ts
import { DatabaseSync } from 'node:sqlite';
import { createMemoryPaymentProvider } from '@angarika/payments';
import { createBilling } from '@angarika/billing';

const db = new DatabaseSync('./data/app.sqlite'); // схема уже применена
const provider = createMemoryPaymentProvider({ secret: 'dev-secret-16-symbols' });
const billing = createBilling({ db, provider, providerName: 'memory' });

const invoice = await billing.createInvoice({
  id: 'inv_1',
  customerId: 'customer-from-host',
  currency: 'RUB',
  items: [{ description: 'Услуга', quantity: 1, unitAmountMinor: 100_000 }],
});
const attempt = await billing.startPayment({
  invoiceId: invoice.id,
  attemptId: 'att_1',
  returnUrl: '/return',
});
// PaymentEvent из очереди/вебхука: metadata содержит billingInvoiceId/billingAttemptId.
await billing.apply(event);
await billing.pollOutbox({ handler: async (effect) => deliver(effect) });
```

`apply()` возвращает `'applied'` для любого durable-зафиксированного исхода
(включая `mismatch`/`failed` в inbox) и `'duplicate'` для повтора;
`listInbox({ status })` показывает, что именно произошло. `pollOutbox`
обрабатывает pending-эффекты в порядке вставки per-invoice, поддерживает
`maxOutboxAttempts`/`outboxRetryDelayMs`, а `effectKey` передаёт получателю
для идемпотентности. Сетевые вызовы провайдера и обработчик outbox выполняются
вне SQLite-транзакций.

Ключевые инварианты: provider-prefixed `event_id` в inbox, metadata
`billingInvoiceId`/`billingAttemptId` как связка с PaymentEvent, ledger
защищён SQLite-триггерами от UPDATE/DELETE, outbox с уникальным `effect_key`
и порядком вставки per-invoice. `customerId` — строка хост-приложения, без
зависимости от auth.
