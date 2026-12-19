import { HttpError, defineFeature, type FeatureDefinition } from '@angarika/core';
import type { QueueProducerPort } from '@angarika/queue';
import { createPaymentWebhookRoute } from './route.js';
import type { PaymentWebhookEndpointOptions } from './endpoint.js';
import type { PaymentProvider } from './ports.js';

export { createPaymentWebhookRoute };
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

export interface PaymentWebhookFeatureDeps {
  readonly provider: PaymentProvider;
  readonly queue: QueueProducerPort;
  readonly onError?: PaymentWebhookEndpointOptions['onError'];
}

/** Feature-привязка webhook: один route, rawBody, без lifecycle и без владения queue. */
export function createPaymentWebhookFeature(): FeatureDefinition<PaymentWebhookFeatureDeps> {
  return defineFeature({
    name: 'payments-webhook',
    create: (deps) => ({
      routes: [
        {
          method: 'POST',
          path: '/payments/webhook',
          rawBody: true,
          description: 'Payment provider webhook (HMAC/verified event)',
          handler: createPaymentWebhookRoute(deps.provider, {
            queue: deps.queue,
            ...(deps.onError === undefined ? {} : { onError: deps.onError }),
          }),
        },
      ],
    }),
  });
}
