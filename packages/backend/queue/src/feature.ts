import { defineFeature, type FeatureDefinition, type FeatureHealth } from '@angarika/core';
import type {
  DeadLetterQueuePort,
  QueueConsumer,
  QueueErrorHandler,
  QueueHandler,
  QueuePort,
  QueueStats,
} from './contract.js';
import type { FeatureHealthStatus } from '@angarika/core';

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
        async health(): Promise<FeatureHealth> {
          const lifecycle: FeatureHealthStatus = started ? 'ok' : 'unavailable';
          const consumerStatus: FeatureHealthStatus =
            started && consumer !== undefined ? 'ok' : 'unavailable';
          const checks: {
            lifecycle: FeatureHealthStatus;
            consumer: FeatureHealthStatus;
            deadLetters?: FeatureHealthStatus;
          } = {
            lifecycle,
            consumer: consumerStatus,
          };
          const details: Record<string, unknown> = {};

          // Наблюдаемость воркера: очередь с DLQ отдаёт глубину и dead-счётчик.
          const stats = await readStats(deps.queue);
          if (stats !== undefined) {
            details.queue = stats;
            checks.deadLetters = stats.dead === 0 ? 'ok' : 'degraded';
          }

          return {
            status: worstOf(Object.values(checks)),
            checks,
            ...(Object.keys(details).length === 0 ? {} : { details }),
          };
        },
      };
    },
  });
}

async function readStats(queue: QueuePort): Promise<QueueStats | undefined> {
  const candidate = queue as Partial<DeadLetterQueuePort>;
  if (typeof candidate.stats !== 'function') return undefined;
  try {
    return await candidate.stats.call(queue);
  } catch {
    return undefined;
  }
}

const STATUS_WEIGHT: Record<FeatureHealthStatus, number> = {
  ok: 0,
  degraded: 1,
  unavailable: 2,
};

function worstOf(statuses: readonly FeatureHealthStatus[]): FeatureHealthStatus {
  let worst: FeatureHealthStatus = 'ok';
  for (const status of statuses) {
    if (STATUS_WEIGHT[status] > STATUS_WEIGHT[worst]) worst = status;
  }
  return worst;
}
