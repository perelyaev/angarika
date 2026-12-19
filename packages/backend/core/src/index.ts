export {
  createApp,
  createRequestId,
  REQUEST_ID_PATTERN,
  App,
  type RouteMethod,
  type RouteOptions,
  type TypedRouteContext,
} from './app.js';
export { requireAuth, requireRole, type AuthPort, type Guard, type Principal } from './auth.js';
export { Context, type Params, type RedirectStatus } from './context.js';
export { cors, installCors, type CorsOptions } from './cors.js';
export {
  defineFeature,
  type FeatureDefinition,
  type FeatureHealth,
  type FeatureHealthStatus,
  type FeatureHttpRoute,
  type FeatureInstance,
  type FeatureMigration,
  type FeatureRoute,
  type FeatureWebSocketRoute,
} from './feature.js';
export {
  HttpError,
  toErrorResponse,
  toRawErrorResponse,
  errorCodes,
  type ErrorCode,
} from './errors.js';
export type { HeadersLike, RawBody, RawResponse, RequestLike } from './http.js';
export type { MailMessage, MailPort } from './mail.js';
export { runMiddleware, type Middleware, type Next } from './middleware.js';
export type { RequestMetricsPort } from './metrics.js';
export { Metrics } from './prometheus.js';
export {
  MemoryRateLimit,
  createMemoryRateLimit,
  rateLimit,
  type MemoryRateLimitOptions,
  type RateLimitMiddlewareOptions,
} from './rate-limit/index.js';
export type {
  CryptoPort,
  JsonSchema,
  QueueConsumeOptions,
  QueueErrorHandler,
  QueueHandler,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- переходный реэкспорт 1.x.
  QueuePort,
  QueueTask,
  RateLimitOptions,
  RateLimitPort,
  RateLimitResult,
  StoragePort,
  StorageSetOptions,
  ValidatorPort,
} from './ports.js';
export {
  Router,
  type GuardInfo,
  type Handler,
  type Match,
  type RouteInfo,
  type RouteSchemas,
} from './router.js';
export type { SchemaIssues, StandardSchemaV1 } from './schema.js';
export { AsyncSchemaError, SchemaIssuesError, schemaIssuesError } from './schema.js';
export { decodeBase64Url, encodeBase64Url } from './encoding.js';
export {
  nullLogger,
  isLogLevel,
  logLevelWeight,
  type LogFields,
  type LogLevel,
  type LoggerPort,
} from './logger.js';
export { operationIdOf } from './naming.js';
export { defaultMessages, type Messages, type MessagesOverride } from './messages.js';
export {
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  isValidCloseCode,
  type CloseCode,
  type Handshake,
  type SendStatus,
  type SocketHandler,
  type SocketLike,
  type UpgradeAccept,
  type UpgradeDecision,
  type UpgradeReject,
  type WebSocketMessageSchemas,
  type WebSocketPort,
} from './ws.js';

export const VERSION = '1.22.1';
