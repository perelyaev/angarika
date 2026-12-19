import { createHmac, timingSafeEqual } from 'node:crypto';
import type { QueueProducerPort } from '@angarika/queue';
import type { PaymentEvent, PaymentWebhookResult } from './ports.js';

export class PaymentWebhookError extends Error {
  readonly code: 'invalid_signature' | 'malformed_webhook';

  constructor(code: 'invalid_signature' | 'malformed_webhook', message: string) {
    super(message);
    this.name = 'PaymentWebhookError';
    this.code = code;
  }
}

export const MIN_WEBHOOK_SECRET_LENGTH = 16;

/** Секрет подписи обязателен и не может быть коротким/пустым. */
export function assertWebhookSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    throw new RangeError(`webhook secret: минимум ${String(MIN_WEBHOOK_SECRET_LENGTH)} символов`);
  }
}

export function signWebhook(rawBody: string | Uint8Array, secret: string): string {
  assertWebhookSecret(secret);
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  signature: string,
  secret: string,
): boolean {
  assertWebhookSecret(secret);
  const expected = Buffer.from(signWebhook(rawBody, secret), 'utf8');
  const actual = Buffer.from(signature, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function parseWebhook(
  rawBody: string | Uint8Array,
  headers: Readonly<Record<string, string>>,
  secret: string,
): PaymentWebhookResult {
  assertWebhookSecret(secret);
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const signature = normalized['x-payment-signature'];
  if (signature === undefined || signature === '') {
    throw new PaymentWebhookError('invalid_signature', 'нет x-payment-signature');
  }
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    throw new PaymentWebhookError('invalid_signature', 'неверная подпись');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody).toString('utf8'),
    );
  } catch {
    throw new PaymentWebhookError('malformed_webhook', 'тело не JSON');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('id' in parsed) ||
    typeof parsed.id !== 'string' ||
    !('type' in parsed) ||
    typeof parsed.type !== 'string' ||
    !('paymentId' in parsed) ||
    typeof parsed.paymentId !== 'string'
  ) {
    throw new PaymentWebhookError('malformed_webhook', 'нет id/type/paymentId');
  }

  const allowed = new Set([
    'payment.pending',
    'payment.awaiting_capture',
    'payment.succeeded',
    'payment.failed',
    'payment.canceled',
  ]);
  if (!allowed.has(parsed.type)) {
    return { kind: 'ignored', providerType: parsed.type, raw: parsed };
  }

  const amount =
    'amount' in parsed &&
    typeof parsed.amount === 'number' &&
    Number.isSafeInteger(parsed.amount) &&
    parsed.amount > 0
      ? parsed.amount
      : undefined;
  const currency =
    'currency' in parsed &&
    typeof parsed.currency === 'string' &&
    /^[A-Z]{3}$/u.test(parsed.currency)
      ? parsed.currency
      : undefined;
  const metadata =
    'metadata' in parsed &&
    typeof parsed.metadata === 'object' &&
    parsed.metadata !== null &&
    !Array.isArray(parsed.metadata) &&
    Object.values(parsed.metadata).every((value) => typeof value === 'string')
      ? (parsed.metadata as Record<string, string>)
      : undefined;

  return {
    kind: 'event',
    event: {
      id: parsed.id,
      type: parsed.type as PaymentEvent['type'],
      paymentId: parsed.paymentId,
      ...(amount === undefined ? {} : { amount }),
      ...(currency === undefined ? {} : { currency }),
      ...(metadata === undefined ? {} : { metadata }),
      raw: parsed,
    },
  };
}

/** Best-effort: enqueue → отметка. Корректность — PaymentEventConsumer. */
export async function enqueuePaymentEvent(
  queue: QueueProducerPort,
  event: PaymentEvent,
): Promise<true> {
  await queue.enqueue('payment.event', event);
  return true;
}

/**
 * @deprecated Используйте enqueuePaymentEvent + PaymentEventConsumer.
 * Best-effort dedup: enqueue → отметка; seen ограничен FIFO `maxSeen`.
 * После вытеснения старый id может быть обработан повторно — это не замена
 * durable-идемпотентности PaymentEventConsumer.
 */
export function createPaymentEventHandler(
  queue: QueueProducerPort,
  maxSeen = 1000,
): (event: PaymentEvent) => Promise<boolean> {
  if (!Number.isInteger(maxSeen) || maxSeen < 1) {
    throw new RangeError('createPaymentEventHandler: maxSeen должен быть целым >= 1');
  }
  const seen = new Set<string>();

  return async (event) => {
    if (seen.has(event.id)) return false;
    await enqueuePaymentEvent(queue, event);
    seen.add(event.id);
    if (seen.size > maxSeen) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  };
}
