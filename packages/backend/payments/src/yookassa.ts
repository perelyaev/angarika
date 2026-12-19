import type {
  CreatePaymentInput,
  PaymentEvent,
  PaymentProvider,
  PaymentSnapshot,
  PaymentStatus,
  PaymentWebhookResult,
} from './ports.js';
import { assertWebhookSecret, parseWebhook, PaymentWebhookError } from './webhook.js';

export interface YooKassaOptions {
  readonly shopId: string;
  readonly secretKey: string;
  readonly webhookSecret: string;
  /** По умолчанию https://api.yookassa.ru/v3. */
  readonly baseUrl?: string;
  /** Таймаут одного HTTP-вызова к API, мс; по умолчанию 30 000. */
  readonly timeoutMs?: number;
}

class YooKassaHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'YooKassaHttpError';
    this.status = status;
    this.body = body;
  }
}

function paymentEventTypeOf(status: PaymentStatus): PaymentEvent['type'] {
  switch (status) {
    case 'succeeded':
      return 'payment.succeeded';
    case 'canceled':
      return 'payment.canceled';
    case 'awaiting_capture':
      return 'payment.awaiting_capture';
    case 'failed':
      return 'payment.failed';
    case 'pending':
      return 'payment.pending';
  }
}

function parseYooKassaNotification(
  rawBody: string | Uint8Array,
  headers: Readonly<Record<string, string>>,
  secret: string,
): { readonly result: PaymentWebhookResult; readonly syntheticId: boolean } {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const signature = normalized['x-payment-signature'];
  if (signature !== undefined && signature !== '') {
    return { result: parseWebhook(rawBody, headers, secret), syntheticId: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8'),
    );
  } catch {
    throw new PaymentWebhookError('malformed_webhook', 'тело не JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new PaymentWebhookError('malformed_webhook', 'тело не JSON-объект');
  }
  const envelope = parsed as Record<string, unknown>;
  const providerObject = envelope.object;
  if (
    envelope.type !== 'notification' ||
    typeof envelope.event !== 'string' ||
    typeof providerObject !== 'object' ||
    providerObject === null
  ) {
    throw new PaymentWebhookError('invalid_signature', 'нет x-payment-signature');
  }
  const payment = providerObject as Record<string, unknown>;
  const paymentId = payment.id;
  if (typeof paymentId !== 'string' || paymentId === '') {
    throw new PaymentWebhookError('malformed_webhook', 'object.id отсутствует');
  }
  const allowed = new Set([
    'payment.succeeded',
    'payment.pending',
    'payment.waiting_for_capture',
    'payment.canceled',
    'payment.failed',
  ]);
  if (!allowed.has(envelope.event)) {
    return {
      result: { kind: 'ignored', providerType: envelope.event, raw: parsed },
      syntheticId: false,
    };
  }
  return {
    result: {
      kind: 'event',
      event: {
        id: `${paymentId}:${envelope.event}`,
        type: paymentEventTypeOf(
          envelope.event === 'payment.waiting_for_capture'
            ? 'awaiting_capture'
            : (envelope.event.slice('payment.'.length) as PaymentStatus),
        ),
        paymentId,
        raw: parsed,
      },
    },
    syntheticId: true,
  };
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
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('ЮKassa: timeoutMs должен быть положительным целым');
  }
  const baseUrl = options.baseUrl ?? 'https://api.yookassa.ru/v3';
  const authorization = `Basic ${Buffer.from(`${options.shopId}:${options.secretKey}`).toString('base64')}`;

  async function call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const headers = new Headers(init.headers);
    headers.set('authorization', authorization);
    headers.set('content-type', 'application/json');
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const errorBody = await response.text().catch(() => '');
        throw new YooKassaHttpError(
          `ЮKassa ${path}: HTTP ${String(response.status)}${errorBody === '' ? '' : `: ${errorBody.slice(0, 200)}`}`,
          response.status,
          errorBody,
        );
      }
      return (await response.json()) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof YooKassaHttpError) throw error;
      if (
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError')
      ) {
        throw new Error(`ЮKassa ${path}: timeout ${String(timeoutMs)}мс`, { cause: error });
      }
      throw error;
    }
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
      !Array.isArray(rawMetadata) &&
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
      const parsed = parseYooKassaNotification(rawBody, headers, options.webhookSecret);
      if (parsed.result.kind === 'ignored') return parsed.result;
      // Событие — подсказка; истину перечитываем через API провайдера.
      const baseEvent: PaymentEvent = {
        id: parsed.result.event.id,
        type: parsed.result.event.type,
        paymentId: parsed.result.event.paymentId,
        ...(parsed.result.event.raw === undefined ? {} : { raw: parsed.result.event.raw }),
      };
      let verified: PaymentSnapshot;
      try {
        verified = await getPayment(parsed.result.event.paymentId);
      } catch (error) {
        if (error instanceof YooKassaHttpError && error.status === 404) {
          // Неподписанный конверт неизвестного платежа не должен порождать
          // событие с типом из вебхука: игнорируем без enqueue.
          return {
            kind: 'ignored',
            providerType: parsed.result.event.type,
            raw: parsed.result.event.raw ?? null,
          };
        }
        throw error;
      }
      const verifiedType = paymentEventTypeOf(verified.status);
      const eventId =
        parsed.syntheticId || verifiedType !== baseEvent.type
          ? `${baseEvent.paymentId}:${verifiedType}`
          : baseEvent.id;
      return {
        kind: 'event',
        event: {
          ...baseEvent,
          id: eventId,
          type: verifiedType,
          ...(verified.amount === undefined ? {} : { amount: verified.amount }),
          ...(verified.currency === undefined ? {} : { currency: verified.currency }),
          ...(verified.metadata === undefined ? {} : { metadata: verified.metadata }),
        },
      };
    },
  };
}
