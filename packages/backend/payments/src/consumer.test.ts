import type { PaymentEvent } from './ports.js';
import type { PaymentEventConsumer } from './consumer.js';
import { describePaymentEventConsumerContract } from './testing.js';

/** Тестовый durable-consumer: UNIQUE по event_id и конфликт → duplicate. */
function memoryConsumer(): PaymentEventConsumer {
  const seen = new Set<string>();
  return {
    apply(event: PaymentEvent) {
      if (seen.has(event.id)) return Promise.resolve('duplicate');
      seen.add(event.id);
      return Promise.resolve('applied');
    },
  };
}

describePaymentEventConsumerContract(memoryConsumer);
