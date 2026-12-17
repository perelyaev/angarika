import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from './memory.js';
import { createPaymentWebhookEndpoint } from './endpoint.js';
import { signWebhook } from './webhook.js';
import type { PaymentProvider } from './ports.js';
import { createApp } from '@angarika/core';
import { createPaymentWebhookRoute } from './route.js';

function body(): string {
  return JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
  });
}

describe('Payment webhook endpoint', () => {
  it('200 + x-request-id на валидной подписи', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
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
      headers: { 'x-payment-signature': signWebhook(raw, 'test-webhook-secret-123') },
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
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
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
      headers: { 'x-payment-signature': signWebhook('{', 'test-webhook-secret-123') },
      requestId: 'r3',
    });

    expect(missing.status).toBe(403);
    expect(bad.status).toBe(403);
    expect(malformed.status).toBe(400);
    expect(JSON.parse(malformed.body)).toMatchObject({ requestId: 'r3' });
  });

  it('неизвестный тип — 200 ignored; 500 зовёт onError, 403 — нет', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const endpoint = createPaymentWebhookEndpoint(provider);
    const ignoredBody = JSON.stringify({
      id: 'evt_unknown',
      type: 'payment.refunded',
      paymentId: 'pay_1',
    });
    const ignored = await endpoint({
      rawBody: ignoredBody,
      headers: { 'x-payment-signature': signWebhook(ignoredBody, 'test-webhook-secret-123') },
      requestId: 'r4',
    });

    expect(ignored.status).toBe(200);
    expect(JSON.parse(ignored.body)).toEqual({ ok: true, ignored: true });

    const errors: string[] = [];
    const failing = {
      createPayment: () => Promise.reject(new Error('unused')),
      getPayment: () => Promise.reject(new Error('unused')),
      handleWebhook: () => Promise.reject(new Error('db down')),
    } satisfies PaymentProvider;
    const failingEndpoint = createPaymentWebhookEndpoint(failing, {
      onError: (_error, requestId) => {
        errors.push(requestId);
      },
    });

    const failed = await failingEndpoint({ rawBody: '{}', headers: {}, requestId: 'r5' });
    expect(failed.status).toBe(500);
    expect(errors).toEqual(['r5']);

    const invalid = await endpoint({ rawBody: '{}', headers: {}, requestId: 'r6' });
    expect(invalid.status).toBe(403);
    expect(errors).toEqual(['r5']);
  });

  it('route через app.handle: 200, x-request-id от ядра, тело не парсится до подписи', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'route',
      returnUrl: '/',
      idempotencyKey: 'route',
    });
    const raw = JSON.stringify({
      id: 'evt_route',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
    });
    const app = createApp();
    app.post('/payments/webhook', {
      handler: createPaymentWebhookRoute(provider),
      rawBody: true,
    });

    const response = await app.fetch(
      new Request('http://localhost/payments/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-payment-signature': signWebhook(raw, 'test-webhook-secret-123'),
        },
        body: raw,
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    await expect(provider.getPayment(payment.paymentId)).resolves.toMatchObject({
      status: 'succeeded',
    });
  });
});
