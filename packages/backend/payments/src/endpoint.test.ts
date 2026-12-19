import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from './memory.js';
import { createPaymentWebhookEndpoint } from './endpoint.js';
import { signWebhook } from './webhook.js';
import type { PaymentEvent, PaymentProvider } from './ports.js';
/* eslint-disable @typescript-eslint/no-deprecated -- тесты намеренно проверяют legacy consume() 1.x */
import { createApp } from '@angarika/core';
import type { QueueProducerPort } from '@angarika/queue';
import { createSqliteQueue } from '@angarika/queue-sqlite';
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
    const endpoint = createPaymentWebhookEndpoint(provider, {
      onEvent: () => Promise.resolve(),
    });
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
      handler: createPaymentWebhookRoute(provider, { onEvent: () => Promise.resolve() }),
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

  it('ошибка durable enqueue → 500, а не 200', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'queue-fail',
      returnUrl: '/',
      idempotencyKey: 'queue-fail',
    });
    const raw = JSON.stringify({
      id: 'evt_fail',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
    });
    const failingQueue: QueueProducerPort = {
      enqueue: () => Promise.reject(new Error('queue down')),
    };
    const errors: string[] = [];
    const endpoint = createPaymentWebhookEndpoint(provider, {
      queue: failingQueue,
      onError: (_error, requestId) => {
        errors.push(requestId);
      },
    });

    const response = await endpoint({
      rawBody: raw,
      headers: { 'x-payment-signature': signWebhook(raw, 'test-webhook-secret-123') },
      requestId: 'rq-fail',
    });

    expect(response.status).toBe(500);
    expect(errors).toEqual(['rq-fail']);
  });

  it('route → durable queue → consumer: событие доходит один раз', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-payments-route-'));
    const filename = join(directory, 'queue.sqlite');
    const queue = createSqliteQueue({ filename, pollIntervalMs: 5, drainTimeoutMs: 100 });
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'route-queue',
      returnUrl: '/',
      idempotencyKey: 'route-queue',
    });
    const raw = JSON.stringify({
      id: 'evt_route_queue',
      type: 'payment.succeeded',
      paymentId: payment.paymentId,
    });
    const seen = new Map<string, number>();
    const consumer = {
      apply(event: PaymentEvent) {
        const next = (seen.get(event.id) ?? 0) + 1;
        seen.set(event.id, next);
        return Promise.resolve(next === 1 ? ('applied' as const) : ('duplicate' as const));
      },
    };
    const consuming = queue.consume(async (task) => {
      if (task.name === 'payment.event') await consumer.apply(task.payload as PaymentEvent);
    });
    const app = createApp().post('/payments/webhook', {
      handler: createPaymentWebhookRoute(provider, { queue }),
      rawBody: true,
    });

    try {
      const response = await app.fetch(
        new Request('http://localhost/payments/webhook', {
          method: 'POST',
          headers: { 'x-payment-signature': signWebhook(raw, 'test-webhook-secret-123') },
          body: raw,
        }),
      );
      expect(response.status).toBe(200);
      for (let index = 0; index < 100 && !seen.has('evt_route_queue'); index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(seen.get('evt_route_queue')).toBe(1);
    } finally {
      await queue.close();
      await consuming;
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
