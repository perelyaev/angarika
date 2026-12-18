/* eslint-disable @typescript-eslint/no-deprecated -- root-экспорт внутренних helper'ов сохранён для 1.x совместимости */
export { buildManifest, type PwaIcon, type PwaManifestConfig } from './manifest.js';
export {
  buildServiceWorker,
  DEFAULT_NETWORK_ONLY,
  type CacheMode,
  type CacheRoute,
  type ServiceWorkerOptions,
} from './service-worker.js';
export {
  DEFAULT_BLOCKED_HEADERS,
  REQUEST_ID_PATTERN,
  classifyResponse,
  computeBackoff,
  filterHeaders,
  generateRequestId,
  parseRetryAfter,
  type OfflineMethod,
  type OfflineMutationInput,
  type OfflineMutationRecord,
  type OfflineQueueOptions,
  type OfflineStatus,
  type ReplayResult,
} from './offline/contract.js';
export {
  createOfflineQueue,
  openOfflineQueue,
  type LockManagerLike,
  type OfflineListOptions,
  type OfflineQueue,
  type OfflineQueueRuntimeOptions,
  type OpenOfflineQueueOptions,
} from './offline/queue.js';
export {
  createMemoryOfflineStore,
  openIndexedDbOfflineStore,
  type NewMutation,
  type OfflineStore,
} from './offline/store.js';
