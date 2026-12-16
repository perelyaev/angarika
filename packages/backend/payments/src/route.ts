import type { Context } from '@angarika/core';
import { createPaymentWebhookEndpoint, type PaymentWebhookEndpointOptions } from './endpoint.js';
import type { PaymentProvider } from './ports.js';

/**
 * Маршрут для app.handle: тело читается один раз как текст и не парсится
 * до проверки подписи. x-request-id формирует HTTP-слой ядра.
 */
export function createPaymentWebhookRoute(
  provider: PaymentProvider,
  options: PaymentWebhookEndpointOptions = {},
): (ctx: Context) => Promise<Response> {
  const endpoint = createPaymentWebhookEndpoint(provider, options);

  return async (ctx) => {
    const rawBody = await ctx.request.text();
    const signature = ctx.request.headers.get('x-payment-signature') ?? '';
    const result = await endpoint({
      rawBody,
      headers: { 'x-payment-signature': signature },
      requestId: ctx.requestId,
    });

    return new Response(result.body, {
      status: result.status,
      headers: result.headers,
    });
  };
}
