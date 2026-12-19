import { createPaymentWebhookEndpoint, type PaymentWebhookEndpointOptions } from './endpoint.js';
import type { PaymentProvider } from './ports.js';

/** Минимальная структурная форма контекста Angarika; ядро не импортируется. */
export interface PaymentWebhookRouteContext {
  readonly request: {
    readonly arrayBuffer?: () => Promise<ArrayBuffer>;
    readonly text: () => Promise<string>;
    readonly headers: {
      readonly get?: (name: string) => string | null;
      readonly has?: (name: string) => boolean;
      readonly entries?: () => Iterable<[string, string]>;
    };
    readonly headersEntries?: () => Iterable<readonly [string, string]>;
  };
  readonly requestId: string;
}

/**
 * Маршрут для app.handle: тело читается один раз как сырые байты
 * (fallback — UTF-8 text) и не парсится до проверки подписи.
 * x-request-id формирует HTTP-слой ядра.
 */
export function createPaymentWebhookRoute(
  provider: PaymentProvider,
  options: PaymentWebhookEndpointOptions = {},
): (ctx: PaymentWebhookRouteContext) => Promise<Response> {
  const endpoint = createPaymentWebhookEndpoint(provider, options);

  return async (ctx) => {
    const rawBody =
      ctx.request.arrayBuffer === undefined
        ? new TextEncoder().encode(await ctx.request.text())
        : new Uint8Array(await ctx.request.arrayBuffer());
    const entries = ctx.request.headersEntries?.();
    const nativeHeaders = ctx.request.headers as unknown as {
      entries?: () => Iterable<[string, string]>;
    };
    const headers = Object.fromEntries(entries ?? nativeHeaders.entries?.() ?? []);
    const result = await endpoint({
      rawBody,
      headers,
      requestId: ctx.requestId,
    });

    return new Response(result.body, {
      status: result.status,
      headers: result.headers,
    });
  };
}
