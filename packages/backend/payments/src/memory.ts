import { randomBytes } from 'node:crypto';
import {
  assertCreatePayment,
  type CreatePaymentInput,
  type PaymentEvent,
  type PaymentProvider,
  type PaymentSnapshot,
  type PaymentStatus,
  type PaymentWebhookResult,
} from './ports.js';
import { assertWebhookSecret, parseWebhook } from './webhook.js';

export interface MemoryPaymentProviderOptions {
  readonly secret?: string;
}

export class MemoryPaymentProvider implements PaymentProvider {
  readonly #secret: string;
  readonly #payments = new Map<string, PaymentSnapshot>();
  readonly #idempotency = new Map<string, string>();
  #counter = 0;

  constructor(options: MemoryPaymentProviderOptions = {}) {
    if (options.secret === undefined) {
      this.#secret = randomBytes(32).toString('hex');
    } else {
      assertWebhookSecret(options.secret);
      this.#secret = options.secret;
    }
  }

  async createPayment(input: CreatePaymentInput): Promise<PaymentSnapshot> {
    assertCreatePayment(input);

    const existing = this.#idempotency.get(input.idempotencyKey);
    if (existing !== undefined) return this.getPayment(existing);

    this.#counter += 1;
    const paymentId = `pay_${String(this.#counter)}`;
    const snapshot: PaymentSnapshot = {
      paymentId,
      status: 'pending',
      confirmationUrl: `/payments/mock/${paymentId}`,
      amount: input.amount,
      currency: input.currency,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    };
    this.#payments.set(paymentId, snapshot);
    this.#idempotency.set(input.idempotencyKey, paymentId);
    return snapshot;
  }

  getPayment(paymentId: string): Promise<PaymentSnapshot> {
    const payment = this.#payments.get(paymentId);
    if (payment === undefined) throw new Error(`payment ${paymentId} не найден`);
    return Promise.resolve(payment);
  }

  async handleWebhook(
    rawBody: string | Uint8Array,
    headers: Readonly<Record<string, string>>,
  ): Promise<PaymentWebhookResult> {
    const result = await Promise.resolve(parseWebhook(rawBody, headers, this.#secret));
    if (result.kind === 'ignored') return result;
    const event = result.event;
    const payment = this.#payments.get(event.paymentId);
    // Неизвестный paymentId — аномалия провайдера/рестарта памяти. Не бросаем
    // неконтрактный Error: событие вернётся как есть, статус не меняется.
    if (payment === undefined) return result;

    const status = statusOf(event.type);
    if (status !== undefined) {
      const next: PaymentSnapshot = { ...payment, status };
      this.#payments.set(payment.paymentId, next);
    }
    return Promise.resolve(result);
  }

  /** Тестовый помощник: секрет для подписи вебхука. */
  get secret(): string {
    return this.#secret;
  }
}

function statusOf(type: PaymentEvent['type']): PaymentStatus | undefined {
  switch (type) {
    case 'payment.succeeded':
      return 'succeeded';
    case 'payment.failed':
      return 'failed';
    case 'payment.canceled':
      return 'canceled';
    case 'payment.awaiting_capture':
      return 'awaiting_capture';
    case 'payment.pending':
      return 'pending';
  }
}

export function createMemoryPaymentProvider(
  options: MemoryPaymentProviderOptions = {},
): MemoryPaymentProvider {
  return new MemoryPaymentProvider(options);
}
