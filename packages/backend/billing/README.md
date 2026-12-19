# @angarika/billing

Отдельный продуктовый слой над `@angarika/payments`: счета, попытки оплаты,
append-only ledger и надёжные эффекты через SQLite inbox/outbox.

Статус: старт реализации — [ADR 0007](../../../docs/adr/0007-billing.md) и
миграция `002_billing_schema`. Runtime-сервис `createBilling`, консьюмер
событий и `pollOutbox` появятся следующими коммитами; сейчас экспортируется
схема и закрытые типы.

```ts
import { MigrationRunner } from '@angarika/migrations';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';
import { billingSchemaMigration } from '@angarika/billing';

const store = createSqliteMigrationStore({ path: './data/app.sqlite' });
await new MigrationRunner({ store, migrations: [billingSchemaMigration] }).migrate();
```

Ключевые инварианты: provider-prefixed `event_id` в inbox, metadata
`billingInvoiceId`/`billingAttemptId` как связка с PaymentEvent, ledger
защищён SQLite-триггерами от UPDATE/DELETE, outbox с уникальным `effect_key`
и порядком вставки per-invoice. `customerId` — строка хост-приложения, без
зависимости от auth.
