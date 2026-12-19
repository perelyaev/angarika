/**
 * Необязательная привязка очереди к Angarika.
 *
 * Отдельный подпуть `@angarika/db/feature`: корень `@angarika/db` не зависит
 * от ядра и остаётся автономным.
 */
export { createQueueWorkerFeature, type QueueWorkerFeatureDeps } from './queue/feature.js';
