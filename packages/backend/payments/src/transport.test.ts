import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';
import { createMemoryPaymentProvider, createPaymentWebhookRoute, signWebhook } from './index.js';

const SECRET = 'transport-webhook-secret-123';

describe('payments: реальный Node-транспорт', () => {
  it('вебхук читает сырые байты (invalid UTF-8 → 400, не 403)', async () => {
    const provider = createMemoryPaymentProvider({ secret: SECRET });
    const app = createApp().post('/payments/webhook', {
      handler: createPaymentWebhookRoute(provider, { onEvent: () => Promise.resolve() }),
      rawBody: true,
    });
    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      fast: true,
    });
    await handle.ready();

    try {
      const raw = Uint8Array.from([0xff, 0xfe, 0xfd]);
      const response = await fetch(`http://127.0.0.1:${String(handle.port)}/payments/webhook`, {
        method: 'POST',
        headers: { 'x-payment-signature': signWebhook(raw, SECRET) },
        body: raw,
      });

      expect(response.status).toBe(400);
      expect(response.headers.get('x-request-id')).toBeTruthy();
    } finally {
      await handle.shutdown({ signal: AbortSignal.timeout(1_000) });
    }
  });

  it('валидный подписанный вебхук через транспорт → 200 и смена статуса', async () => {
    const provider = createMemoryPaymentProvider({ secret: SECRET });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'transport',
      returnUrl: '/',
      idempotencyKey: 'transport-1',
    });
    const raw = JSON.stringify({
      id: 'evt_transport',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
    });
    const app = createApp().post('/payments/webhook', {
      handler: createPaymentWebhookRoute(provider, { onEvent: () => Promise.resolve() }),
      rawBody: true,
    });
    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      fast: true,
    });
    await handle.ready();

    try {
      const response = await fetch(`http://127.0.0.1:${String(handle.port)}/payments/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-payment-signature': signWebhook(raw, SECRET),
        },
        body: raw,
      });

      expect(response.status).toBe(200);
      await expect(provider.getPayment(payment.paymentId)).resolves.toMatchObject({
        status: 'succeeded',
      });
    } finally {
      await handle.shutdown({ signal: AbortSignal.timeout(1_000) });
    }
  });
});
