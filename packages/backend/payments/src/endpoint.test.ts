import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from './memory.js';
import { createPaymentWebhookEndpoint } from './endpoint.js';
import { signWebhook } from './webhook.js';

function body(): string {
  return JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
  });
}

describe('Payment webhook endpoint', () => {
  it('200 + x-request-id на валидной подписи', async () => {
    const provider = createMemoryPaymentProvider({ secret: 's3cret' });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'x',
      returnUrl: '/',
      idempotencyKey: 'endpoint',
    });
    const raw = JSON.stringify({
      id: 'evt_1',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
    });
    const endpoint = createPaymentWebhookEndpoint(provider);
    const response = await endpoint({
      rawBody: raw,
      headers: { 'x-payment-signature': signWebhook(raw, 's3cret') },
      requestId: 'req-123',
    });

    expect(response.status).toBe(200);
    expect(response.headers['x-request-id']).toBe('req-123');
    await expect(provider.getPayment(payment.paymentId)).resolves.toMatchObject({
      status: 'succeeded',
    });
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  });

  it('403 на отсутствующей/неверной подписи, 400 на битом теле', async () => {
    const provider = createMemoryPaymentProvider({ secret: 's3cret' });
    const endpoint = createPaymentWebhookEndpoint(provider);
    const raw = body();

    const missing = await endpoint({ rawBody: raw, headers: {}, requestId: 'r1' });
    const bad = await endpoint({
      rawBody: raw,
      headers: { 'x-payment-signature': 'bad' },
      requestId: 'r2',
    });
    const malformed = await endpoint({
      rawBody: '{',
      headers: { 'x-payment-signature': signWebhook('{', 's3cret') },
      requestId: 'r3',
    });

    expect(missing.status).toBe(403);
    expect(bad.status).toBe(403);
    expect(malformed.status).toBe(400);
    expect(JSON.parse(malformed.body)).toMatchObject({ requestId: 'r3' });
  });
});
