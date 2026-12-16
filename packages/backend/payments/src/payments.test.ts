import { describe, expect, it } from 'vitest';
import type { QueuePort, QueueTask } from '@angarika/core';
import {
  createMemoryPaymentProvider,
  createPaymentEventHandler,
  mapYooKassaStatus,
  requirePaymentProvider,
  signWebhook,
  PaymentWebhookError,
} from './index.js';

function eventBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
    ...overrides,
  });
}

function memoryQueue(): QueuePort & { tasks: QueueTask[] } {
  const tasks: QueueTask[] = [];
  return {
    tasks,
    enqueue: (name, payload) => {
      tasks.push({ id: `q_${String(tasks.length + 1)}`, name, payload });
      return Promise.resolve(`q_${String(tasks.length)}`);
    },
    consume: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
}

describe('PaymentProvider: memory', () => {
  it('create → confirmation → webhook → succeeded; idempotencyKey не создаёт второй платёж', async () => {
    const provider = createMemoryPaymentProvider({ secret: 's3cret' });
    const input = {
      amount: 125_000,
      currency: 'RUB',
      description: 'Бронь',
      returnUrl: '/pay/return',
      idempotencyKey: 'order-1',
    };

    const first = await provider.createPayment(input);
    const second = await provider.createPayment(input);
    expect(first.paymentId).toBe(second.paymentId);
    expect(first.confirmationUrl).toContain(first.paymentId);

    const body = eventBody({ paymentId: first.paymentId });
    const event = await provider.handleWebhook(body, {
      'x-payment-signature': signWebhook(body, 's3cret'),
    });

    expect(event).toMatchObject({ id: 'evt_1', type: 'payment.succeeded' });
    await expect(provider.getPayment(first.paymentId)).resolves.toMatchObject({
      status: 'succeeded',
    });
  });

  it('отклоняет отрицательную/нулевую сумму и не-ISO валюту', async () => {
    const provider = createMemoryPaymentProvider();
    const base = {
      currency: 'RUB',
      description: 'x',
      returnUrl: '/',
      idempotencyKey: 'k',
    };

    await expect(provider.createPayment({ ...base, amount: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(provider.createPayment({ ...base, amount: -1 })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(
      provider.createPayment({ ...base, amount: 1, currency: 'rub' }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('подпись: валидная, невалидная и отсутствующая', async () => {
    const provider = createMemoryPaymentProvider({ secret: 's3cret' });
    const payment = await provider.createPayment({
      amount: 100,
      currency: 'RUB',
      description: 'x',
      returnUrl: '/',
      idempotencyKey: 'sig',
    });
    const body = eventBody({ paymentId: payment.paymentId });

    await expect(
      provider.handleWebhook(body, { 'x-payment-signature': 'nope' }),
    ).rejects.toMatchObject({ code: 'invalid_signature' });
    await expect(provider.handleWebhook(body, {})).rejects.toBeInstanceOf(PaymentWebhookError);
    await expect(
      provider.handleWebhook(body, {
        'x-payment-signature': signWebhook(body, 's3cret'),
      }),
    ).resolves.toMatchObject({ id: 'evt_1' });
  });

  it('подписанный вебхук с неизвестным paymentId возвращает событие, не Error', async () => {
    const provider = createMemoryPaymentProvider({ secret: 's3cret' });
    const body = eventBody({ paymentId: 'missing' });

    await expect(
      provider.handleWebhook(body, {
        'x-payment-signature': signWebhook(body, 's3cret'),
      }),
    ).resolves.toMatchObject({ paymentId: 'missing' });
  });
});

describe('PaymentProvider: webhook queue и 503', () => {
  it('идемпотентен по event id: два одинаковых вебхука → одна задача', async () => {
    const queue = memoryQueue();
    const handler = createPaymentEventHandler(queue);
    const event = {
      id: 'evt_1',
      type: 'payment.succeeded' as const,
      paymentId: 'pay_1',
    };

    await expect(handler(event)).resolves.toBe(true);
    await expect(handler(event)).resolves.toBe(false);
    expect(queue.tasks).toHaveLength(1);
    expect(queue.tasks[0]).toMatchObject({ name: 'payment.event', payload: event });
  });

  it('без провайдера — HttpError 503 payments_unavailable', () => {
    try {
      requirePaymentProvider(undefined);
      expect.unreachable('должен быть 503');
    } catch (error) {
      expect(error).toMatchObject({ status: 503, code: 'payments_unavailable' });
    }
  });
});

describe('ЮKassa mapping', () => {
  it('неизвестный статус не становится succeeded', () => {
    expect(mapYooKassaStatus('succeeded')).toBe('succeeded');
    expect(mapYooKassaStatus('waiting_for_capture')).toBe('awaiting_capture');
    expect(mapYooKassaStatus('canceled')).toBe('canceled');
    expect(mapYooKassaStatus('brand_new_status')).toBe('pending');
  });
});
