# @angarika/billing

Отдельный продуктовый слой над `@angarika/payments`: счета, попытки оплаты,
append-only ledger и надёжные эффекты через SQLite inbox/outbox.

Статус: реализованы [ADR 0007](../../../docs/adr/0007-billing.md), миграции
`002_billing_schema` и `003_billing_outbox_dead_at`, `createBilling`,
inbox-консьюмер и `pollOutbox`.

```ts
import { MigrationRunner } from '@angarika/migrations';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';
import { billingMigrations } from '@angarika/billing';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
await new MigrationRunner({ store, migrations: billingMigrations }).migrate();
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
`listInbox({ status })` показывает, что именно произошло. `listInboxPage`,
`listLedgerPage` и `listDeadPage` отдают `{ items, nextCursor? }`: inbox и
ledger идут по `id`, dead — по монотонному `dead_seq` (не по часам), поэтому
письмо, умершее после уже просмотренного курсора или внутри того же batch-а,
не теряется. `listDead` использует тот же порядок — это изменение порядка
выдачи относительно 1.21.0 (форма ответа прежняя); старые dead-строки имеют
`dead_seq = 0` и идут первыми.
`pollOutbox`
обрабатывает pending-эффекты в порядке вставки per-invoice, поддерживает
`maxOutboxAttempts`/`outboxRetryDelayMs`, а `effectKey` передаёт получателю
для идемпотентности. Сетевые вызовы провайдера и обработчик outbox выполняются
вне SQLite-транзакций.

Ошибки сервиса типизированы: `BillingError` с `code: 'invalid' | 'conflict' |
'not_found'` (наследник `RangeError` для совместимости). HTTP-адаптер
маппит их в 400/409/404, не разбирая текст сообщения.

## HTTP-адаптер (`@angarika/billing/http`)

```ts
import {
  createInvoiceRoute,
  getInvoiceRoute,
  listDeadRoute,
  listInboxRoute,
  startPaymentRoute,
} from '@angarika/billing/http';

const auth = {
  customerId: (ctx) => ctx.principal?.id, // обязателен
  canAccessInvoice: (ctx, invoice) => ctx.principal?.id === invoice.customerId, // обязателен
};

app.post('/billing/invoices', createInvoiceRoute(billing, { customerId: auth.customerId }));
app.get('/billing/invoices/:id', getInvoiceRoute(billing, auth));
app.post('/billing/invoices/:id/payments', startPaymentRoute(billing, auth));

// Read-only ops; admin обязателен и проверяется на монтировании.
// Страничные admin-маршруты принимают BillingWithPages (его возвращает
// createBilling); внешняя реализация только Billing для них не подходит.
const admin = (ctx) => ctx.principal?.roles?.includes('admin') === true;
app.get('/billing/admin/inbox', listInboxRoute(billing, { admin, limit: 20 }));
app.get('/billing/admin/outbox/dead', listDeadRoute(billing, { admin, limit: 20 }));
// ?cursor=<x-next-cursor> — следующая страница; заголовок отдаётся только
// когда страница не последняя. Кросс-доменному SPA нужен
// exposeHeaders: ['x-next-cursor'] в @angarika/cors.
```

Фича монтируется одной строкой и сама владеет consumer/poll lifecycle:

```ts
app.mount(createBillingFeature(), {
  billing,
  queue,
  customerId: auth.customerId,
  canAccessInvoice: auth.canAccessInvoice,
  admin,
  onOutboxEffect: deliverReceipt,
});
```

`start()` открывает `queue.openConsumer()` и запускает pollOutbox; `stop()`
останавливает только их и ждёт in-flight. Store, queue и provider остаются
во владении хоста; `billingMigrations` (`002` + `003`) только декларируются,
SQL применяет хост. Если применить только `002`, `createSqliteBillingStore`
сразу откажет с просьбой применить `003_billing_outbox_dead_at`.

`createInvoice` в HTTP: `invoiceId` — ключ идемпотентности, повтор того же
содержимого возвращает существующий счёт (`200`), другой content — `409`.
`invoiceId` публично проверяем на существование (`409` на занятый id при
другом содержимом), поэтому генерируйте его непредсказуемо (`inv_` +
random-суффикс); содержимое счёта при этом не раскрывается.
`startPayment` при сбое провайдера (`PaymentProviderError`: сеть, HTTP,
невалидный снимок) возвращает `502 payment_provider_unavailable`, при сбое
storage/логики — `500 billing_internal_error`. Оба ответа несут
`retryWithSameAttemptId: true`: повторяйте с тем же `attemptId`, потому что
pending-attempt и `idempotencyKey` уже durable. У ЮKassa таймаут 30 000 мс
внутри запроса; клиентский таймаут должен это учитывать. Админские маршруты
отдают сырые события (включая `rawBody`/payload) — их защита целиком на хосте.
Прямой вызов `billing.startPayment()` (без HTTP) тоже получает
`PaymentProviderError` с исходной ошибкой в `cause`.

Demo-цепочка (`demo/backend/billing.ts`): payments webhook → SQLite queue →
billing inbox/ledger → outbox. `demo/scripts/billing-simulate.mjs` — dev-only
симулятор подписанного вебхука; это не HTTP-маршрут.

Ключевые инварианты: provider-prefixed `event_id` в inbox, metadata
`billingInvoiceId`/`billingAttemptId` как связка с PaymentEvent, ledger
защищён SQLite-триггерами от UPDATE/DELETE, outbox с уникальным `effect_key`
и порядком вставки per-invoice. `customerId` — строка хост-приложения, без
зависимости от auth.
