import { describe, expect, it } from 'vitest';
import type { PaymentEvent } from './ports.js';

/**
 * Durable-идемпотентность — обязанность потребителя, не payments-пакета.
 * Приложение хранит event_id с UNIQUE и маппит конфликт в 'duplicate'.
 */
export interface PaymentEventConsumer {
  apply(event: PaymentEvent): Promise<'applied' | 'duplicate'>;
}

export type PaymentEventConsumerFactory = () => PaymentEventConsumer;

export function describePaymentEventConsumerContract(factory: PaymentEventConsumerFactory): void {
  // Гонка проверяется только на асинхронных реализациях: синхронная
  // memory-фикстура проходит race-тест по построению.
  const event = (id: string): PaymentEvent => ({
    id,
    type: 'payment.succeeded',
    paymentId: 'pay_1',
  });

  describe('PaymentEventConsumer: идемпотентность', () => {
    it('applied → duplicate → новый id снова applied', async () => {
      const consumer = factory();
      await expect(consumer.apply(event('evt_1'))).resolves.toBe('applied');
      await expect(consumer.apply(event('evt_1'))).resolves.toBe('duplicate');
      await expect(consumer.apply(event('evt_2'))).resolves.toBe('applied');
    });

    it('параллельные apply одного id: ровно один applied, без throw', async () => {
      const consumer = factory();
      const results = await Promise.all([
        consumer.apply(event('evt_race')),
        consumer.apply(event('evt_race')),
      ]);

      expect(results.sort()).toEqual(['applied', 'duplicate']);
    });

    it('первый apply упал → повтор даёт applied (событие не потеряно)', async () => {
      const consumer = factory();
      let first = true;
      const retrying: PaymentEventConsumer = {
        apply: async (input) => {
          if (first) {
            first = false;
            throw new Error('db unavailable');
          }
          return consumer.apply(input);
        },
      };

      await expect(retrying.apply(event('evt_retry'))).rejects.toThrow('db unavailable');
      await expect(retrying.apply(event('evt_retry'))).resolves.toBe('applied');
    });
  });
}
