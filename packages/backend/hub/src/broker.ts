/**
 * Порт брокера: publish/subscribe по каналам.
 *
 * Контракт сознательно не предполагает процесс-локальности: сетевой брокер
 * (Redis/NATS) реализуется этим же интерфейсом. Отсюда ограничения, которые
 * LocalBroker тоже соблюдает:
 * - содержимое сообщения не интерпретируется (только строка);
 * - порядок доставки между узлами не гарантируется — только внутри одного
 *   publish в LocalBroker.
 */
export interface BrokerPort {
  publish(channel: string, message: string): void;
  /** Возвращает отписку. */
  subscribe(channel: string, handler: (message: string) => void): () => void;
}

/** In-process брокер: реализация по умолчанию и тест контракта. */
export function createLocalBroker(): BrokerPort {
  const handlers = new Map<string, Set<(message: string) => void>>();

  return {
    publish(channel: string, message: string): void {
      const set = handlers.get(channel);
      if (set === undefined) return;

      // Копия: подписчик может отписаться прямо во время доставки.
      for (const handler of [...set]) handler(message);
    },

    subscribe(channel: string, handler: (message: string) => void): () => void {
      let set = handlers.get(channel);
      if (set === undefined) {
        set = new Set();
        handlers.set(channel, set);
      }
      set.add(handler);

      return () => {
        set.delete(handler);
        if (set.size === 0) handlers.delete(channel);
      };
    },
  };
}
