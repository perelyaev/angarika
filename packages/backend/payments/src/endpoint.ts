import type { QueueProducerPort } from '@angarika/queue';
import type { PaymentEvent, PaymentProvider } from './ports.js';
import { enqueuePaymentEvent, PaymentWebhookError } from './webhook.js';

export interface PaymentWebhookRequest {
  /** Сырые байты тела; не пере-сериализованный JSON. */
  readonly rawBody: string | Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly requestId: string;
}

export interface PaymentWebhookEndpointOptions {
  /** Только системные 500; 403/400 — ожидаемые отказы. */
  readonly onError?: (error: unknown, requestId: string) => void;
  /** Durable-приёмник события: 200 отдаётся только после успешного enqueue. */
  readonly queue?: QueueProducerPort;
  /** Альтернатива queue: приложение само сохраняет событие до ответа 200. */
  readonly onEvent?: (event: PaymentEvent) => Promise<void>;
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
  options: PaymentWebhookEndpointOptions = {},
): (request: PaymentWebhookRequest) => Promise<PaymentWebhookResponse> {
  return async ({ rawBody, headers, requestId }) => {
    const baseHeaders = {
      'content-type': 'application/json; charset=utf-8',
      'x-request-id': requestId,
    };

    try {
      const result = await provider.handleWebhook(rawBody, headers);
      if (result.kind === 'event') {
        if (options.onEvent !== undefined) {
          await options.onEvent(result.event);
        } else if (options.queue !== undefined) {
          await enqueuePaymentEvent(options.queue, result.event);
        } else {
          throw new Error('payment webhook: не настроен приём событий (queue или onEvent)');
        }
      }
      return {
        status: 200,
        headers: baseHeaders,
        body: JSON.stringify(
          result.kind === 'ignored' ? { ok: true, ignored: true } : { ok: true },
        ),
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

      options.onError?.(error, requestId);
      return {
        status: 500,
        headers: baseHeaders,
        body: JSON.stringify({ ok: false, error: 'payment_webhook_failed', requestId }),
      };
    }
  };
}
