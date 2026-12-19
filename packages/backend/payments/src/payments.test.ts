import { describe, expect, it } from 'vitest';
import { HttpError } from '@angarika/core';
import type { QueueProducerPort, QueueTask } from '@angarika/queue';
import {
  createMemoryPaymentProvider,
  createYooKassaProvider,
  // Тест намеренно проверяет deprecated-алиас.
  createPaymentEventHandler,
  mapYooKassaStatus,
  requirePaymentProvider,
  signWebhook,
  PaymentWebhookError,
} from './index.js';
import { requirePaymentProvider as requireHttpPaymentProvider } from './http.js';

function eventBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'evt_1',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
    ...overrides,
  });
}

function memoryQueue(): QueueProducerPort & { tasks: QueueTask[] } {
  const tasks: QueueTask[] = [];
  return {
    tasks,
    enqueue: (name, payload) => {
      tasks.push({ id: `q_${String(tasks.length + 1)}`, name, payload });
      return Promise.resolve(`q_${String(tasks.length)}`);
    },
  };
}

describe('PaymentProvider: memory', () => {
  it('create → confirmation → webhook → succeeded; idempotencyKey не создаёт второй платёж', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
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
      'x-payment-signature': signWebhook(body, 'test-webhook-secret-123'),
    });

    expect(event).toMatchObject({
      kind: 'event',
      event: { id: 'evt_1', type: 'payment.succeeded' },
    });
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
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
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
        'x-payment-signature': signWebhook(body, 'test-webhook-secret-123'),
      }),
    ).resolves.toMatchObject({ kind: 'event', event: { id: 'evt_1' } });
  });

  it('подписанный вебхук с неизвестным paymentId возвращает событие, не Error', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const body = eventBody({ paymentId: 'missing' });

    await expect(
      provider.handleWebhook(body, {
        'x-payment-signature': signWebhook(body, 'test-webhook-secret-123'),
      }),
    ).resolves.toMatchObject({ kind: 'event', event: { paymentId: 'missing' } });
  });

  it('неизвестный тип события — ignored, без ошибки', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'test-webhook-secret-123' });
    const body = eventBody({ type: 'payment.refunded' });

    await expect(
      provider.handleWebhook(body, {
        'x-payment-signature': signWebhook(body, 'test-webhook-secret-123'),
      }),
    ).resolves.toMatchObject({ kind: 'ignored', providerType: 'payment.refunded' });
  });
});

describe('PaymentProvider: webhook queue и 503', () => {
  it('идемпотентен по event id: два одинаковых вебхука → одна задача', async () => {
    const queue = memoryQueue();
    // eslint-disable-next-line @typescript-eslint/no-deprecated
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

  it('enqueue упал → отметки нет, повтор вебхука повторяет enqueue', async () => {
    let calls = 0;
    const queue = memoryQueue();
    const flaky: typeof queue = {
      ...queue,
      enqueue: (name, payload) => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error('queue down'));
        return queue.enqueue(name, payload);
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const handler = createPaymentEventHandler(flaky);
    const event = { id: 'evt_flaky', type: 'payment.succeeded' as const, paymentId: 'pay_1' };

    await expect(handler(event)).rejects.toThrow('queue down');
    await expect(handler(event)).resolves.toBe(true);
    expect(calls).toBe(2);
    expect(queue.tasks).toHaveLength(1);
  });

  it('deprecated handler: seen ограничен maxSeen, старые id вытесняются FIFO', async () => {
    const queue = memoryQueue();
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const handler = createPaymentEventHandler(queue, 2);
    const event = (id: string) => ({
      id,
      type: 'payment.succeeded' as const,
      paymentId: 'pay_1',
    });

    await expect(handler(event('e1'))).resolves.toBe(true);
    await expect(handler(event('e2'))).resolves.toBe(true);
    await expect(handler(event('e1'))).resolves.toBe(false);
    await expect(handler(event('e3'))).resolves.toBe(true);
    await expect(handler(event('e1'))).resolves.toBe(true);
    expect(queue.tasks.map((task) => (task.payload as { id: string }).id)).toEqual([
      'e1',
      'e2',
      'e3',
      'e1',
    ]);
  });

  it('deprecated handler: нецелый maxSeen или < 1 → RangeError', () => {
    const queue = memoryQueue();
    for (const maxSeen of [0, -1, 1.5]) {
      expect(() =>
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        createPaymentEventHandler(queue, maxSeen),
      ).toThrow(RangeError);
    }
  });

  it('без провайдера — HttpError 503 payments_unavailable', () => {
    try {
      requirePaymentProvider(undefined);
      expect.unreachable('должен быть 503');
    } catch (error) {
      expect(error).toMatchObject({ status: 503, code: 'payments_unavailable' });
    }
  });

  it('http-binding: requirePaymentProvider бросает HttpError ядра', () => {
    try {
      requireHttpPaymentProvider(undefined);
      expect.unreachable('должен быть HttpError 503');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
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

  it('webhook secret обязателен и не короткий; memory генерирует случайный', () => {
    expect(() => createMemoryPaymentProvider({ secret: '' })).toThrow(RangeError);
    expect(() => createMemoryPaymentProvider({ secret: 'short' })).toThrow(RangeError);
    expect(() =>
      createYooKassaProvider({ shopId: 'shop', secretKey: 'key', webhookSecret: '' }),
    ).toThrow(RangeError);

    const first = createMemoryPaymentProvider();
    const second = createMemoryPaymentProvider();
    expect(first.secret.length).toBeGreaterThanOrEqual(16);
    expect(first.secret).not.toBe(second.secret);
  });
});
