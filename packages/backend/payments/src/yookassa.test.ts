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

  it('404 от getPayment → ignored и никакого события с типом из вебхука', async () => {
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
      kind: 'ignored',
      providerType: 'payment.succeeded',
    });
    expect(result).not.toHaveProperty('event');
  });

  it('id события следует проверенному статусу, а не имени события вебхука', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((): Promise<Response> => {
        calls += 1;
        const status = calls === 1 ? 'pending' : 'succeeded';
        return Promise.resolve(
          jsonResponse({
            id: 'pay_race',
            status,
            amount: { value: '10.00', currency: 'RUB' },
          }),
        );
      }),
    );
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      type: 'notification',
      event: 'payment.succeeded',
      object: { id: 'pay_race' },
    });

    const first = await provider.handleWebhook(raw, {});
    const second = await provider.handleWebhook(raw, {});

    expect(first).toMatchObject({
      kind: 'event',
      event: { id: 'pay_race:payment.pending', type: 'payment.pending' },
    });
    expect(second).toMatchObject({
      kind: 'event',
      event: { id: 'pay_race:payment.succeeded', type: 'payment.succeeded' },
    });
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
      kind: 'ignored',
    });
  });

  it('HMAC-путь: при лаге API id события следует проверенному статусу', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((): Promise<Response> => {
        calls += 1;
        return Promise.resolve(
          jsonResponse({
            id: 'pay_hmac_race',
            status: calls === 1 ? 'pending' : 'succeeded',
            amount: { value: '10.00', currency: 'RUB' },
          }),
        );
      }),
    );
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
    });
    const raw = JSON.stringify({
      id: 'evt_hmac',
      type: 'payment.succeeded',
      paymentId: 'pay_hmac_race',
    });
    const headers = { 'x-payment-signature': signWebhook(raw, SECRET) };

    const first = await provider.handleWebhook(raw, headers);
    const second = await provider.handleWebhook(raw, headers);

    expect(first).toMatchObject({
      kind: 'event',
      event: { id: 'pay_hmac_race:payment.pending', type: 'payment.pending' },
    });
    expect(second).toMatchObject({
      kind: 'event',
      event: { id: 'evt_hmac', type: 'payment.succeeded' },
    });
  });

  it('timeout: зависший fetch обрывается и даёт понятную ошибку', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: unknown, init?: RequestInit): Promise<Response> =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal === undefined || signal === null) {
              reject(new Error('no abort signal'));
              return;
            }
            signal.addEventListener('abort', () => {
              const reason: unknown = signal.reason;
              reject(reason instanceof Error ? reason : new Error('aborted'));
            });
          }),
      ),
    );
    const provider = createYooKassaProvider({
      shopId: 'shop',
      secretKey: 'secret',
      webhookSecret: SECRET,
      timeoutMs: 20,
    });

    await expect(provider.getPayment('pay_1')).rejects.toThrow(/timeout 20/u);
  });

  it('timeoutMs: нецелый или <= 0 — RangeError', () => {
    for (const timeoutMs of [0, -1, 1.5]) {
      expect(() =>
        createYooKassaProvider({
          shopId: 'shop',
          secretKey: 'secret',
          webhookSecret: SECRET,
          timeoutMs,
        }),
      ).toThrow(RangeError);
    }
  });
});
