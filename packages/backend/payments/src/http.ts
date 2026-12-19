import { HttpError } from '@angarika/core';
import type { PaymentProvider } from './ports.js';

export { createPaymentWebhookRoute } from './route.js';
export type {
  PaymentWebhookEndpointOptions,
  PaymentWebhookRequest,
  PaymentWebhookResponse,
} from './endpoint.js';
export { PaymentWebhookError } from './webhook.js';

/** HTTP-версия helper'а: для Angarika-роутов нужен именно HttpError ядра. */
export function requirePaymentProvider(provider: PaymentProvider | undefined): PaymentProvider {
  if (provider === undefined) {
    throw new HttpError(503, 'payments_unavailable', { code: 'payments_unavailable' });
  }
  return provider;
}
