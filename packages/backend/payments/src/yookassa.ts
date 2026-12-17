import type {
  CreatePaymentInput,
  PaymentEvent,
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
    let amount: number | undefined;
    let currency: string | undefined;
    const rawAmount = raw.amount;
    if (typeof rawAmount === 'object' && rawAmount !== null) {
      const value =
        'value' in rawAmount && typeof rawAmount.value === 'string' ? rawAmount.value : undefined;
      const rawCurrency =
        'currency' in rawAmount && typeof rawAmount.currency === 'string'
          ? rawAmount.currency
          : undefined;
      if (value !== undefined && rawCurrency === 'RUB') {
        const minor = Math.round(Number(value) * 100);
        if (Number.isSafeInteger(minor) && minor > 0) {
          amount = minor;
          currency = rawCurrency;
        }
      }
    }
    const rawMetadata = raw.metadata;
    const metadata =
      typeof rawMetadata === 'object' &&
      rawMetadata !== null &&
      Object.values(rawMetadata).every((value) => typeof value === 'string')
        ? (rawMetadata as Record<string, string>)
        : undefined;
    return {
      paymentId: id,
      status: mapYooKassaStatus(status),
      ...(url === undefined ? {} : { confirmationUrl: url }),
      ...(amount === undefined ? {} : { amount }),
      ...(currency === undefined ? {} : { currency }),
      ...(metadata === undefined ? {} : { metadata }),
      raw,
    };
  }

  const getPayment = async (paymentId: string): Promise<PaymentSnapshot> =>
    snapshot(await call(`/payments/${encodeURIComponent(paymentId)}`, { method: 'GET' }));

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

    getPayment,

    async handleWebhook(
      rawBody: string | Uint8Array,
      headers: Readonly<Record<string, string>>,
    ): Promise<PaymentWebhookResult> {
      const parsed = parseWebhook(rawBody, headers, options.webhookSecret);
      if (parsed.kind === 'ignored') return parsed;
      // Событие — подсказка; истину перечитываем через API провайдера.
      const verified = await getPayment(parsed.event.paymentId);
      const type: PaymentEvent['type'] =
        verified.status === 'succeeded'
          ? 'payment.succeeded'
          : verified.status === 'canceled'
            ? 'payment.canceled'
            : verified.status === 'awaiting_capture'
              ? 'payment.awaiting_capture'
              : verified.status === 'failed'
                ? 'payment.failed'
                : 'payment.pending';
      return {
        kind: 'event',
        event: {
          ...parsed.event,
          type,
          ...(verified.amount === undefined ? {} : { amount: verified.amount }),
          ...(verified.currency === undefined ? {} : { currency: verified.currency }),
          ...(verified.metadata === undefined ? {} : { metadata: verified.metadata }),
        },
      };
    },
  };
}
