import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from '@angarika/payments';
import { createBilling } from './index.js';
import { billingOutboxDeadAtMigration, billingSchemaMigration } from './migrations.js';

describe('billing: совместимость createBilling({ db }) 1.x', () => {
  it('старая форма продолжает работать через SQLite-адаптер', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(billingSchemaMigration.up);
    db.exec(billingOutboxDeadAtMigration.up);
    const billing = createBilling({
      db,
      provider: createMemoryPaymentProvider({ secret: 'billing-compat-secret-123' }),
      providerName: 'memory',
      now: () => 1000,
    });

    await expect(
      billing.createInvoice({
        id: 'inv_compat',
        customerId: 'c',
        currency: 'RUB',
        items: [{ description: 'A', quantity: 1, unitAmountMinor: 1000 }],
      }),
    ).resolves.toMatchObject({ id: 'inv_compat', status: 'open' });
    db.close();
  });
});
