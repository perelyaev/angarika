import type {
  CreatePaymentInput,
  PaymentProvider,
  PaymentSnapshot,
  PaymentStatus,
  PaymentWebhookResult,
} from './ports.js';
import { assertWebhookSecret, parseWebhook } from './webhook.js';

export interface YooKassaOptions {
  readonly shopId: string;
  readonly secretKey: string;
  readonly webhookSecret: string;
  /** По умолчанию https://api.yookassa.ru/v3. */
  readonly baseUrl?: string;
}

/** ЮKassa status → закрытый контракт; неизвестное не становится succeeded. */
export function mapYooKassaStatus(status: string): PaymentStatus {
  switch (status) {
    case 'succeeded':
      return 'succeeded';
    case 'canceled':
      return 'canceled';
    case 'waiting_for_capture':
      return 'awaiting_capture';
    case 'pending':
    default:
      return 'pending';
  }
}

/**
 * Скелет сверен со спецификацией, но не с живым кабинетом ЮKassa.
 * Перед боем проверить формат подписи и Idempotence-Key на тестовом
 * окружении провайдера. Поддерживается только RUB.
 */
export function createYooKassaProvider(options: YooKassaOptions): PaymentProvider {
  assertWebhookSecret(options.webhookSecret);
  const baseUrl = options.baseUrl ?? 'https://api.yookassa.ru/v3';
  const authorization = `Basic ${Buffer.from(`${options.shopId}:${options.secretKey}`).toString('base64')}`;

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const headers = new Headers(init.headers);
    headers.set('authorization', authorization);
    headers.set('content-type', 'application/json');
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (!response.ok) {
      throw new Error(`ЮKassa ${path}: HTTP ${String(response.status)}`);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  function snapshot(raw: Record<string, unknown>): PaymentSnapshot {
    const id = raw.id;
    const status = raw.status;
    if (typeof id !== 'string' || typeof status !== 'string') {
      throw new Error('ЮKassa: ответ без id/status');
    }
    const confirmation = raw.confirmation;
    const url =
      typeof confirmation === 'object' &&
      confirmation !== null &&
      'confirmation_url' in confirmation &&
      typeof confirmation.confirmation_url === 'string'
        ? confirmation.confirmation_url
        : undefined;
    return {
      paymentId: id,
      status: mapYooKassaStatus(status),
      ...(url === undefined ? {} : { confirmationUrl: url }),
      raw,
    };
  }

  return {
    async createPayment(input: CreatePaymentInput): Promise<PaymentSnapshot> {
      if (input.currency !== 'RUB') {
        throw new RangeError('ЮKassa-скелет поддерживает только RUB');
      }
      const raw = await call('/payments', {
        method: 'POST',
        headers: { 'idempotence-key': input.idempotencyKey },
        body: JSON.stringify({
          amount: { value: (input.amount / 100).toFixed(2), currency: input.currency },
          capture: true,
          description: input.description,
          confirmation: { type: 'redirect', return_url: input.returnUrl },
          metadata: input.metadata,
        }),
      });
      return snapshot(raw);
    },

    async getPayment(paymentId: string): Promise<PaymentSnapshot> {
      return snapshot(await call(`/payments/${encodeURIComponent(paymentId)}`, { method: 'GET' }));
    },

    handleWebhook(
      rawBody: string | Uint8Array,
      headers: Readonly<Record<string, string>>,
    ): Promise<PaymentWebhookResult> {
      return Promise.resolve(parseWebhook(rawBody, headers, options.webhookSecret));
    },
  };
}
