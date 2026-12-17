import { afterEach, describe, expect, it, vi } from 'vitest';
import { createYooKassaProvider } from './yookassa.js';
import { signWebhook } from './webhook.js';

const SECRET = 'yookassa-test-webhook-secret';

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function urlOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof input === 'object' && input !== null && 'url' in input) {
    return String(input.url);
  }
  return '';
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ЮKassa: вебхуки и перечитывание платежа', () => {
  it('реальный конверт notification: истина из getPayment, поля вебхука не протекают', async () => {
    const fetchMock = vi.fn((input: unknown): Promise<Response> => {
      if (urlOf(input).endsWith('/payments/pay_1')) {
        return Promise.resolve(
          jsonResponse({
            id: 'pay_1',
            status: 'succeeded',
            amount: { value: '100.00', currency: 'RUB' },
            metadata: { source: 'api' },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ error: 'unexpected' }, 500));
    });
    vi.stubGlobal('fetch', fetchMock);
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      type: 'notification',
      event: 'payment.canceled',
      object: {
        id: 'pay_1',
        amount: 999,
        currency: 'USD',
        metadata: { source: 'webhook' },
      },
    });

    const result = await provider.handleWebhook(raw, {});

    expect(result).toMatchObject({
      kind: 'event',
      event: {
        type: 'payment.succeeded',
        paymentId: 'pay_1',
        amount: 10_000,
        currency: 'RUB',
        metadata: { source: 'api' },
      },
    });
    if (result.kind === 'event') {
      expect(result.event.raw).toMatchObject({ type: 'notification' });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('404 от getPayment → событие без непроверенных amount/currency', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((): Promise<Response> => Promise.resolve(new Response('not found', { status: 404 }))),
    );
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      type: 'notification',
      event: 'payment.succeeded',
      object: {
        id: 'missing',
        amount: { value: '100.00', currency: 'RUB' },
        metadata: { source: 'webhook' },
      },
    });

    const result = await provider.handleWebhook(raw, {});

    expect(result).toMatchObject({
      kind: 'event',
      event: { type: 'payment.succeeded', paymentId: 'missing' },
    });
    if (result.kind === 'event') {
      expect(result.event.amount).toBeUndefined();
      expect(result.event.currency).toBeUndefined();
      expect(result.event.metadata).toBeUndefined();
    }
  });

  it('нормализованное тело без подписи отклоняется', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((): Promise<Response> => Promise.resolve(new Response('not found', { status: 404 }))),
    );
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      id: 'evt_1',
      type: 'payment.succeeded',
      paymentId: 'pay_1',
    });

    await expect(provider.handleWebhook(raw, {})).rejects.toMatchObject({
      code: 'invalid_signature',
    });
    await expect(
      provider.handleWebhook(raw, { 'x-payment-signature': signWebhook(raw, SECRET) }),
    ).resolves.toMatchObject({
      kind: 'event',
      event: { paymentId: 'pay_1', type: 'payment.succeeded' },
    });
  });
});
