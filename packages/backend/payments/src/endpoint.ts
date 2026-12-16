import type { PaymentProvider } from './ports.js';
import { PaymentWebhookError } from './webhook.js';

export interface PaymentWebhookRequest {
  /** Сырые байты тела; не пере-сериализованный JSON. */
  readonly rawBody: string | Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly requestId: string;
}

export interface PaymentWebhookResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/**
 * Runtime-neutral endpoint: транспорт отдаёт сырое тело и заголовки.
 * 403 — плохая подпись, 400 — невалидное тело, 500 — ошибка применения.
 */
export function createPaymentWebhookEndpoint(
  provider: PaymentProvider,
): (request: PaymentWebhookRequest) => Promise<PaymentWebhookResponse> {
  return async ({ rawBody, headers, requestId }) => {
    const baseHeaders = {
      'content-type': 'application/json; charset=utf-8',
      'x-request-id': requestId,
    };

    try {
      await provider.handleWebhook(rawBody, headers);
      return {
        status: 200,
        headers: baseHeaders,
        body: JSON.stringify({ ok: true }),
      };
    } catch (error) {
      if (error instanceof PaymentWebhookError) {
        const status = error.code === 'invalid_signature' ? 403 : 400;
        return {
          status,
          headers: baseHeaders,
          body: JSON.stringify({ ok: false, error: error.code, requestId }),
        };
      }

      return {
        status: 500,
        headers: baseHeaders,
        body: JSON.stringify({ ok: false, error: 'payment_webhook_failed', requestId }),
      };
    }
  };
}
