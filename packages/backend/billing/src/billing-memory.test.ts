import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from '@angarika/payments';
import { createBilling } from './billing.js';
import { createMemoryBillingStore } from './memory-store.js';
import { BILLING_METADATA_ATTEMPT_ID, BILLING_METADATA_INVOICE_ID } from './types.js';

describe('createBilling на memory-эталоне BillingStore', () => {
  it('доменный сервис работает без SQLite: счёт → оплата → ledger → outbox', async () => {
    let now = 1000;
    const provider = createMemoryPaymentProvider({ secret: 'billing-memory-secret-123' });
    const billing = createBilling({
      store: createMemoryBillingStore(),
      provider,
      providerName: 'memory',
      now: () => now,
    });

    await billing.createInvoice({
      id: 'inv_1',
      customerId: 'customer-1',
      currency: 'RUB',
      items: [{ description: 'A item', quantity: 2, unitAmountMinor: 500 }],
    });
    const attempt = await billing.startPayment({
      invoiceId: 'inv_1',
      attemptId: 'att_1',
      returnUrl: '/return',
    });
    expect(attempt).toMatchObject({ status: 'created', amountMinor: 1000 });
    expect(typeof attempt.providerPaymentId).toBe('string');
    expect(attempt.providerPaymentId).toBeDefined();

    const applied = await billing.apply({
      id: 'evt_1',
      type: 'payment.succeeded',
      paymentId: attempt.providerPaymentId ?? '',
      amount: 1000,
      currency: 'RUB',
      metadata: {
        [BILLING_METADATA_INVOICE_ID]: 'inv_1',
        [BILLING_METADATA_ATTEMPT_ID]: 'att_1',
      },
    });
    expect(applied).toBe('applied');
    await expect(billing.getInvoice('inv_1')).resolves.toMatchObject({ status: 'paid' });
    expect(await billing.listLedger('inv_1')).toHaveLength(1);

    now = 2000;
    const effects: string[] = [];
    await expect(
      billing.pollOutbox({
        handler: (effect) => {
          effects.push(effect.effectKey);
        },
      }),
    ).resolves.toEqual({ delivered: 1, failed: 0, dead: 0 });
    expect(effects).toEqual(['memory:evt_1:payment.succeeded']);
    await expect(billing.pollOutbox({ handler: () => undefined })).resolves.toEqual({
      delivered: 0,
      failed: 0,
      dead: 0,
    });
  });
});
