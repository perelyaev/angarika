import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import type { QueueProducerPort } from '@angarika/queue';
import { createMemoryPaymentProvider, signWebhook, type PaymentEvent } from './index.js';
import { createPaymentWebhookFeature } from './http.js';

describe('createPaymentWebhookFeature', () => {
  it('монтирует POST /payments/webhook с rawBody и enqueue в producer', async () => {
    const secret = 'payments-feature-secret-123';
    const provider = createMemoryPaymentProvider({ secret });
    const tasks: { readonly name: string; readonly payload: unknown }[] = [];
    const queue: QueueProducerPort = {
      enqueue(name, payload) {
        tasks.push({ name, payload });
        return Promise.resolve(`task-${String(tasks.length)}`);
      },
    };
    const app = createApp().mount(createPaymentWebhookFeature(), { provider, queue });
    const payment = await provider.createPayment({
      amount: 12500,
      currency: 'RUB',
      description: 'Feature webhook',
      returnUrl: '/',
      idempotencyKey: 'feature-webhook-1',
    });
    const event: PaymentEvent = {
      id: 'evt_feature_webhook',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
      amount: 12500,
      currency: 'RUB',
    };
    const raw = JSON.stringify(event, null, 2);
    const response = await app.fetch(
      new Request('http://payments-feature.test/payments/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-payment-signature': signWebhook(raw, secret),
        },
        body: raw,
      }),
    );

    expect(response.status).toBe(200);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ name: 'payment.event' });
    expect((tasks[0]?.payload as PaymentEvent).id).toBe('evt_feature_webhook');

    await app.start();
    await app.stop();
    expect(app.featureMigrations()).toEqual([]);
  });
});
