import type { PaymentEvent } from './ports.js';

/**
 * Durable-идемпотентность — обязанность потребителя, не payments-пакета.
 * Приложение хранит event_id с UNIQUE и маппит конфликт в 'duplicate'.
 */
export interface PaymentEventConsumer {
  apply(event: PaymentEvent): Promise<'applied' | 'duplicate'>;
}

export type PaymentEventConsumerFactory = () => PaymentEventConsumer;
