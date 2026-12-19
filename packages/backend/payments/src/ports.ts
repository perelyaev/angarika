/** Закрытый union: провайдерские статусы не протекают в контракт. */
export type PaymentStatus = 'pending' | 'awaiting_capture' | 'succeeded' | 'failed' | 'canceled';

export type PaymentEventType =
  | 'payment.pending'
  | 'payment.awaiting_capture'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.canceled';

export interface CreatePaymentInput {
  /** Целые минорные единицы по ISO 4217; для JPY — сами йены. */
  readonly amount: number;
  readonly currency: string;
  readonly description: string;
  readonly returnUrl: string;
  readonly idempotencyKey: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export interface PaymentSnapshot {
  readonly paymentId: string;
  readonly status: PaymentStatus;
  readonly confirmationUrl?: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** Сырые данные провайдера; наружу без редактирования не отдавать. */
  readonly raw?: unknown;
}

export interface PaymentEvent {
  readonly id: string;
  readonly type: PaymentEventType;
  readonly paymentId: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly raw?: unknown;
}

export type PaymentWebhookResult =
  | { readonly kind: 'event'; readonly event: PaymentEvent }
  | { readonly kind: 'ignored'; readonly providerType: string; readonly raw: unknown };

export interface PaymentProvider {
  createPayment(input: CreatePaymentInput): Promise<PaymentSnapshot>;
  getPayment(paymentId: string): Promise<PaymentSnapshot>;
  handleWebhook(
    rawBody: string | Uint8Array,
    headers: Readonly<Record<string, string>>,
  ): Promise<PaymentWebhookResult>;
}

export function assertCreatePayment(input: CreatePaymentInput): void {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new RangeError('payment.amount: целое > 0 в минорных единицах');
  }
  if (!/^[A-Z]{3}$/u.test(input.currency)) {
    throw new RangeError('payment.currency: ISO 4217, три заглавные буквы');
  }
  if (input.idempotencyKey.trim() === '') {
    throw new RangeError('payment.idempotencyKey: обязателен');
  }
}

/** Core-free ошибка отсутствующего провайдера; несёт HTTP-статус и код. */
export class PaymentUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'payments_unavailable';

  constructor() {
    super('payments_unavailable');
    this.name = 'PaymentUnavailableError';
  }
}

/**
 * Эндпоинт без провайдера: предсказуемый 503, а не падение.
 *
 * Корневой helper не зависит от ядра и бросает PaymentUnavailableError
 * (status/code совместимы с прежним контрактом). Для Angarika HTTP-привязки
 * используйте `requirePaymentProvider` из `@angarika/payments/http`: он
 * бросает HttpError ядра.
 */
export function requirePaymentProvider(provider: PaymentProvider | undefined): PaymentProvider {
  if (provider === undefined) {
    throw new PaymentUnavailableError();
  }
  return provider;
}
