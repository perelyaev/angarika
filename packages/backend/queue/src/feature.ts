import { defineFeature, type FeatureDefinition, type FeatureHealth } from '@angarika/core';
import type { QueueConsumer, QueueErrorHandler, QueueHandler, QueuePort } from './contract.js';

export interface QueueWorkerFeatureDeps {
  readonly queue: QueuePort;
  readonly handler: QueueHandler;
  readonly onError?: QueueErrorHandler;
}

/**
 * Feature-привязка одного потребителя очереди.
 *
 * Фича владеет только открытым consumer handle: start() вызывает
 * openConsumer(), stop() — consumer.stop(); очередь остаётся у хоста и не
 * закрывается.
 */
export function createQueueWorkerFeature(): FeatureDefinition<QueueWorkerFeatureDeps> {
  return defineFeature({
    name: 'queue-worker',
    create(deps) {
      let consumer: QueueConsumer | undefined;
      let started = false;

      return {
        async start() {
          if (started) return;
          consumer = await deps.queue.openConsumer(
            deps.handler,
            deps.onError === undefined ? undefined : { onError: deps.onError },
          );
          started = true;
        },
        async stop() {
          if (!started) return;
          started = false;
          const current = consumer;
          consumer = undefined;
          await current?.stop();
        },
        health(): Promise<FeatureHealth> {
          return Promise.resolve({
            status: started && consumer !== undefined ? 'ok' : 'unavailable',
            checks: {
              lifecycle: started ? 'ok' : 'unavailable',
              consumer: started && consumer !== undefined ? 'ok' : 'unavailable',
            },
          });
        },
      };
    },
  });
}
