import { createHmac, timingSafeEqual } from 'node:crypto';
import type { QueuePort } from '@angarika/core';
import type { PaymentEvent } from './ports.js';

export class PaymentWebhookError extends Error {
  readonly code: 'invalid_signature' | 'malformed_webhook';

  constructor(code: 'invalid_signature' | 'malformed_webhook', message: string) {
    super(message);
    this.name = 'PaymentWebhookError';
    this.code = code;
  }
}

export function signWebhook(rawBody: string | Uint8Array, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  signature: string,
  secret: string,
): boolean {
  const expected = Buffer.from(signWebhook(rawBody, secret), 'utf8');
  const actual = Buffer.from(signature, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function parseWebhook(
  rawBody: string | Uint8Array,
  headers: Readonly<Record<string, string>>,
  secret: string,
): PaymentEvent {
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
    throw new PaymentWebhookError('malformed_webhook', `неизвестный type: ${parsed.type}`);
  }

  return {
    id: parsed.id,
    type: parsed.type as PaymentEvent['type'],
    paymentId: parsed.paymentId,
    raw: parsed,
  };
}

/** Идемпотентность по id события провайдера: повторный вебхук не дублирует enqueue. */
export function createPaymentEventHandler(
  queue: QueuePort,
): (event: PaymentEvent) => Promise<boolean> {
  const seen = new Set<string>();

  return async (event) => {
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    await queue.enqueue('payment.event', event);
    return true;
  };
}
