import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createMemoryQueue } from '@angarika/queue';
import { createMemoryPaymentProvider, type PaymentEvent } from '@angarika/payments';
import { createBilling, type PaymentAttempt } from './billing.js';
import { createBillingFeature } from './http.js';
import { createMemoryBillingStore } from './memory-store.js';
import { BILLING_SCHEMA_MIGRATION_ID } from './migrations.js';
import { BILLING_METADATA_ATTEMPT_ID, BILLING_METADATA_INVOICE_ID } from './types.js';

function jsonRequest(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://billing-feature.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function waitFor(check: () => Promise<boolean> | boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timeout: ${label}`);
}

describe('createBillingFeature', () => {
  it('монтирует routes, запускает consumer/poll, отдаёт health и не закрывает чужую queue', async () => {
    const store = createMemoryBillingStore();
    const provider = createMemoryPaymentProvider({ secret: 'billing-feature-secret-123' });
    const billing = createBilling({
      store,
      provider,
      providerName: 'memory',
      now: () => 1000,
    });
    const queue = createMemoryQueue();
    const effects: string[] = [];
    const app = createApp().mount(createBillingFeature(), {
      billing,
      queue,
      customerId: (ctx) => ctx.header('x-customer') ?? undefined,
      canAccessInvoice: (ctx, invoice) => ctx.header('x-customer') === invoice.customerId,
      admin: (ctx) => ctx.header('x-admin') === '1',
      onOutboxEffect: (effect) => {
        effects.push(effect.effectKey);
      },
      pollIntervalMs: 5,
    });
    expect(app.featureMigrations().map((migration) => migration.id)).toContain(
      BILLING_SCHEMA_MIGRATION_ID,
    );

    await app.start();
    await app.start();

    const invoiceResponse = await app.fetch(
      jsonRequest(
        '/billing/invoices',
        {
          id: 'inv_feature',
          currency: 'RUB',
          items: [{ description: 'Feature item', quantity: 1, unitAmountMinor: 500 }],
        },
        { 'x-customer': 'customer-1' },
      ),
    );
    expect(invoiceResponse.status).toBe(201);
    const paymentResponse = await app.fetch(
      jsonRequest(
        '/billing/invoices/inv_feature/payments',
        { attemptId: 'att_feature', returnUrl: '/' },
        { 'x-customer': 'customer-1' },
      ),
    );
    expect(paymentResponse.status).toBe(200);
    const attempt = (await paymentResponse.json()) as PaymentAttempt;
    const event: PaymentEvent = {
      id: 'evt_feature',
      type: 'payment.succeeded',
      paymentId: attempt.providerPaymentId ?? '',
      amount: attempt.amountMinor,
      currency: attempt.currency,
      metadata: {
        [BILLING_METADATA_INVOICE_ID]: 'inv_feature',
        [BILLING_METADATA_ATTEMPT_ID]: 'att_feature',
      },
    };

    await queue.enqueue('payment.event', event);
    await waitFor(
      async () => (await billing.getInvoice('inv_feature'))?.status === 'paid',
      'inbox',
    );
    await waitFor(() => effects.length === 1, 'outbox poll');
    expect(effects).toEqual(['memory:evt_feature:payment.succeeded']);
    const health = await app.health();
    expect(health).toMatchObject({
      status: 'ok',
      checks: { billing: 'ok' },
      details: {
        features: {
          billing: { checks: { lifecycle: 'ok', store: 'ok', consumer: 'ok', poll: 'ok' } },
        },
      },
    });

    await app.stop();
    await app.stop();
    await expect(app.health()).resolves.toMatchObject({ status: 'unavailable' });
    // queue/store принадлежат хосту: после остановки фичи очередь не закрыта.
    await expect(queue.enqueue('after-stop', { ok: true })).resolves.toEqual(expect.any(String));
    const next = await queue.openConsumer(() => undefined);
    await next.stop();
    await queue.close();
  });

  it('stop ждёт уже начатый outbox-poll (in-flight handler)', async () => {
    let releaseEffect!: () => void;
    const effectGate = new Promise<void>((resolve) => {
      releaseEffect = resolve;
    });
    let effectStarted = false;
    const store = createMemoryBillingStore();
    const provider = createMemoryPaymentProvider({ secret: 'billing-feature-secret-456' });
    const billing = createBilling({ store, provider, providerName: 'memory', now: () => 1000 });
    const queue = createMemoryQueue();
    const app = createApp().mount(createBillingFeature(), {
      billing,
      queue,
      customerId: () => 'customer-1',
      canAccessInvoice: () => true,
      pollIntervalMs: 5,
      onOutboxEffect: async () => {
        effectStarted = true;
        await effectGate;
      },
    });
    await billing.createInvoice({
      id: 'inv_stop',
      customerId: 'customer-1',
      currency: 'RUB',
      items: [{ description: 'Stop item', quantity: 1, unitAmountMinor: 500 }],
    });
    const attempt = await billing.startPayment({
      invoiceId: 'inv_stop',
      attemptId: 'att_stop',
      returnUrl: '/',
    });
    await billing.apply({
      id: 'evt_stop',
      type: 'payment.succeeded',
      paymentId: attempt.providerPaymentId ?? '',
      amount: attempt.amountMinor,
      currency: attempt.currency,
      metadata: {
        [BILLING_METADATA_INVOICE_ID]: 'inv_stop',
        [BILLING_METADATA_ATTEMPT_ID]: 'att_stop',
      },
    });

    await app.start();
    await waitFor(() => effectStarted, 'outbox handler start');
    let stopped = false;
    const stopping = app.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    releaseEffect();
    await stopping;
    await queue.close();
  });
});
