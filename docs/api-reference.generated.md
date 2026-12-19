# Публичные точки входа (сгенерировано)

Файл собран из `scripts/public-api.golden.json`: runtime-экспорты сняты
с собранных dist-входов, type-only имена — из `.d.ts`. Не редактируйте
вручную; перегенерируйте `node scripts/api-reference.mjs --update`.

## @angarika/auth

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `jwtAuth`, `signJwt`, `verifyJwt` | `JwtAuthOptions`, `JwtSignOptions`, `JwtVerifyOptions` |

## @angarika/billing

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `BILLING_METADATA_ATTEMPT_ID`, `BILLING_METADATA_INVOICE_ID`, `BILLING_OUTBOX_DEAD_AT_MIGRATION_ID`, `BILLING_SCHEMA_MIGRATION_ID`, `BillingError`, `PaymentProviderError`, `billingMigrations`, `billingOutboxDeadAtMigration`, `billingSchemaMigration`, `createBilling`, `createMemoryBillingStore` | `ApplyBillingEventInput`, `BeginPaymentRejection`, `BeginPaymentStoreInput`, `BeginPaymentStoreResult`, `Billing`, `BillingErrorCode`, `BillingInboxEvent`, `BillingInboxStatus`, `BillingInvoiceStatus`, `BillingLedgerEntry`, `BillingLedgerEntryType`, `BillingOptions`, `BillingOutboxDeadEffect`, `BillingOutboxEffect`, `BillingOutboxHandler`, `BillingOutboxStatus`, `BillingPage`, `BillingPaymentAttemptStatus`, `BillingStore`, `BillingWithPages`, `CompletePaymentAttemptInput`, `CreateInvoiceInput`, `CreateInvoiceItemInput`, `Invoice`, `InvoiceItem`, `LegacySqliteBillingOptions`, `OutboxMarkFailedInput`, `PaymentAttempt`, `PollOutboxOptions`, `PollOutboxResult`, `StartPaymentInput` |
| `./http` | `createBillingFeature`, `createInvoiceRoute`, `getInvoiceRoute`, `listDeadRoute`, `listInboxRoute`, `startPaymentRoute` | `BillingAdminRouteOptions`, `BillingCustomerIdResolver`, `BillingCustomerOptions`, `BillingFeatureDeps`, `BillingInvoiceAccess`, `BillingInvoiceRouteOptions` |
| `./sqlite` | `createSqliteBillingStore` | `SqliteBillingStoreOptions` |
| `./testing` | `describeBillingStoreContract` | `BillingStoreFactory` |

## @angarika/cli

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `CliError`, `CommandRegistry`, `ConfigNotFoundError`, `ExitCode`, `UsageError`, `contractVersion`, `defineCommand`, `defineConfig`, `runCli` | `AngarikaConfig`, `AngarikaDatabaseConfig`, `AngarikaDoctorConfig`, `AngarikaGeneratorsConfig`, `AngarikaQueueConfig`, `AppLike`, `ArgSpec`, `Command`, `CommandContext`, `ExitCodeValue`, `GuardInfoIR`, `LoadedApp`, `LoadedConfig`, `OpenApiInfoConfig`, `OptionSpec`, `ParsedOptions`, `RouteIR`, `RunCliOptions`, `ToJsonSchema` |

## @angarika/client-generator

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `generateClient`, `writeClient` | `ClientOptions` |

## @angarika/core

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `App`, `AsyncSchemaError`, `Context`, `HttpError`, `REQUEST_ID_PATTERN`, `Router`, `SEND_BACKPRESSURED`, `SEND_CLOSED`, `SEND_OK`, `SchemaIssuesError`, `VERSION`, `createApp`, `createRequestId`, `decodeBase64Url`, `defaultMessages`, `defineFeature`, `encodeBase64Url`, `errorCodes`, `isLogLevel`, `isValidCloseCode`, `logLevelWeight`, `nullLogger`, `operationIdOf`, `requireAuth`, `requireRole`, `runMiddleware`, `schemaIssuesError`, `toErrorResponse`, `toRawErrorResponse` | `AuthPort`, `CloseCode`, `CryptoPort`, `ErrorCode`, `FeatureDefinition`, `FeatureHealth`, `FeatureHealthStatus`, `FeatureHttpRoute`, `FeatureInstance`, `FeatureMigration`, `FeatureRoute`, `FeatureWebSocketRoute`, `Guard`, `GuardInfo`, `Handler`, `Handshake`, `HeadersLike`, `JsonSchema`, `LogFields`, `LogLevel`, `LoggerPort`, `MailMessage`, `MailPort`, `Match`, `Messages`, `MessagesOverride`, `Middleware`, `Next`, `Params`, `Principal`, `QueueConsumeOptions`, `QueueErrorHandler`, `QueueHandler`, `QueuePort`, `QueueTask`, `RateLimitOptions`, `RateLimitPort`, `RateLimitResult`, `RawBody`, `RawResponse`, `RedirectStatus`, `RequestLike`, `RequestMetricsPort`, `RouteInfo`, `RouteMethod`, `RouteOptions`, `RouteSchemas`, `SchemaIssues`, `SendStatus`, `SocketHandler`, `SocketLike`, `StandardSchemaV1`, `StoragePort`, `StorageSetOptions`, `TypedRouteContext`, `UpgradeAccept`, `UpgradeDecision`, `UpgradeReject`, `ValidatorPort`, `WebSocketMessageSchemas`, `WebSocketPort` |

## @angarika/cors

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `cors`, `installCors` | `CorsOptions` |

## @angarika/file-server

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `resolvePath`, `serveStatic` | `ResolveResult`, `ServeStaticOptions` |

## @angarika/hub

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `createHub`, `createLocalBroker` | `BrokerPort`, `Hub`, `HubHistoryRecord`, `HubOptions` |
| `./feature` | `createHubFeature` | `HubFeatureDeps`, `HubFeatureWebSocketOptions` |

## @angarika/mail

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `SmtpError`, `SmtpMail` | `SmtpMailOptions` |

## @angarika/mcp

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MCP_PROTOCOL_VERSION`, `RpcError`, `createMcpServer`, `generateTools`, `serveStdio` | `JsonSchema`, `McpOptions`, `McpServer`, `McpServerOptions`, `ToolDefinition` |

## @angarika/metrics

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `Metrics`, `startMetricsServer` | `MetricsServer` |

## @angarika/migrations

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `ChecksumMismatchError`, `DuplicateMigrationError`, `MigrationError`, `MigrationExecutionError`, `MigrationFileError`, `MigrationNameError`, `MigrationOrderError`, `MigrationRunner`, `MissingDownMigrationError`, `SeedExecutionError`, `checksumOf`, `discoverMigrations`, `discoverSeeds`, `normalizeSql` | `MigrateOptions`, `MigrateResult`, `Migration`, `MigrationDriver`, `MigrationRecord`, `MigrationRunnerOptions`, `MigrationState`, `MigrationStatus`, `MigrationStatusValue`, `MigrationStep`, `MigrationStore`, `RollbackOptions`, `RollbackResult`, `Seed`, `SeedOptions`, `SeedResult` |
| `./sqlite` | `MIGRATIONS_TABLE`, `SqliteMigrationStore`, `createSqliteMigrationStore` | `SqliteMigrationStoreOptions` |

## @angarika/node

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `listen`, `nodeCrypto`, `serve`, `stderrLogger` | `HealthOptions`, `ListenHandle`, `ListenOptions`, `ListenStats`, `ShutdownOptions`, `ShutdownResult`, `SocketState`, `StderrLoggerOptions`, `UpgradeContext`, `UpgradeListener` |

## @angarika/openapi

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `generateOpenApi` | `JsonSchema`, `OpenApiDocument`, `OpenApiInfo`, `OpenApiOptions`, `OpenApiServer` |

## @angarika/payments

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemoryPaymentProvider`, `PaymentUnavailableError`, `PaymentWebhookError`, `assertCreatePayment`, `createMemoryPaymentProvider`, `createPaymentEventHandler`, `createPaymentWebhookEndpoint`, `createPaymentWebhookRoute`, `createYooKassaProvider`, `enqueuePaymentEvent`, `mapYooKassaStatus`, `parseWebhook`, `requirePaymentProvider`, `signWebhook`, `verifyWebhookSignature` | `CreatePaymentInput`, `MemoryPaymentProviderOptions`, `PaymentEvent`, `PaymentEventConsumer`, `PaymentEventConsumerFactory`, `PaymentEventType`, `PaymentProvider`, `PaymentSnapshot`, `PaymentStatus`, `PaymentWebhookEndpointOptions`, `PaymentWebhookRequest`, `PaymentWebhookResponse`, `PaymentWebhookResult`, `YooKassaOptions` |
| `./http` | `PaymentWebhookError`, `createPaymentWebhookFeature`, `createPaymentWebhookRoute`, `requirePaymentProvider` | `PaymentWebhookEndpointOptions`, `PaymentWebhookFeatureDeps`, `PaymentWebhookRequest`, `PaymentWebhookResponse` |
| `./testing` | `describePaymentEventConsumerContract` | `PaymentEventConsumer`, `PaymentEventConsumerFactory` |

## @angarika/pwa

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `DEFAULT_BLOCKED_HEADERS`, `DEFAULT_NETWORK_ONLY`, `REQUEST_ID_PATTERN`, `buildManifest`, `buildServiceWorker`, `classifyResponse`, `computeBackoff`, `createMemoryOfflineStore`, `createOfflineQueue`, `filterHeaders`, `generateRequestId`, `openIndexedDbOfflineStore`, `openOfflineQueue`, `parseRetryAfter` | `CacheMode`, `CacheRoute`, `LockManagerLike`, `NewMutation`, `OfflineListOptions`, `OfflineMethod`, `OfflineMutationInput`, `OfflineMutationRecord`, `OfflineQueue`, `OfflineQueueOptions`, `OfflineQueueRuntimeOptions`, `OfflineStatus`, `OfflineStore`, `OpenOfflineQueueOptions`, `PwaIcon`, `PwaManifestConfig`, `ReplayResult`, `ServiceWorkerOptions` |

## @angarika/queue

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemoryQueue`, `createMemoryQueue` | `AtLeastOnceQueuePort`, `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `DeadLetterQueuePort`, `MemoryQueueOptions`, `QueueConsumeOptions`, `QueueConsumer`, `QueueEnqueueOptions`, `QueueErrorHandler`, `QueueHandler`, `QueuePort`, `QueueProducerPort`, `QueueStats`, `QueueTask` |
| `./feature` | `createQueueWorkerFeature` | `QueueWorkerFeatureDeps` |

## @angarika/queue-sqlite

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `CannotRequeueError`, `DlqNotFoundError`, `SqliteQueue`, `createSqliteQueue` | `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `SqliteQueueOptions`, `SqliteQueueStats` |

## @angarika/rate-limit

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemoryRateLimit`, `createMemoryRateLimit`, `rateLimit` | `MemoryRateLimitOptions`, `RateLimitMiddlewareOptions` |

## @angarika/react

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `AngarikaProvider`, `useAngarika`, `useMutation`, `useQuery`, `useSubscription` | `AngarikaProviderProps`, `MutationMutator`, `QueryFetcher`, `SubscriptionConnection`, `SubscriptionConnector`, `SubscriptionHandlers`, `UseMutationResult`, `UseQueryOptions`, `UseQueryResult`, `UseSubscriptionOptions`, `UseSubscriptionResult` |

## @angarika/render-react

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `PageBuildError`, `createPageHandler`, `normalizeSearchText` | `CreatePageHandlerOptions`, `LoadedPageModule`, `MarkdownPageModule`, `PageCacheMode`, `PageDataContext`, `PageDebugInfo`, `PageHandler`, `PageHandlerContext`, `PageHandlerInput`, `PageHandlerResult`, `PageLayoutModule`, `PageLayoutProps`, `PageModule`, `PageRender`, `PageRoute`, `PageValidation` |
| `./build-pages` | `PAGE_MANIFEST_FILE`, `buildPages`, `renderMarkdown`, `watchPages` | `BuildPagesApi`, `BuildPagesOptions`, `LoadEsbuild`, `PageBuildEntry`, `PageBuildKind`, `PageBuildManifest`, `WatchPagesOptions` |

## @angarika/storage

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemoryStorage`, `createMemoryStorage` | `MemoryStorageOptions` |

## @angarika/storage-sqlite

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MIGRATIONS_TABLE`, `SqliteMigrationStore`, `SqliteStorage`, `createSqliteMigrationStore`, `createSqliteStorage` | `SqliteMigrationStoreOptions`, `SqliteStorageOptions` |

## @angarika/testing

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemorySocket`, `MemoryTransport`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`, `describeQueuePortContract`, `describeRateLimitContract`, `describeStorageContract` | `AtLeastOnceQueueHarness`, `AtLeastOnceQueueInstance`, `ClockLike`, `CreateOptions`, `DeadLetterEntryLike`, `DeadLetterPageLike`, `DeadLetterQueueHarness`, `DeadLetterQueueInstance`, `QueueConsumerLike`, `QueueHarness`, `QueueInstance`, `QueuePortFactory`, `QueuePortLike`, `QueueStatsLike`, `QueueTaskLike`, `RateLimitContractOptions`, `StorageContractOptions`, `UpgradeResult` |

## @angarika/vue

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `createAngarikaPlugin`, `provideAngarika`, `useAngarika`, `useMutation`, `useQuery`, `useSubscription` | `MutationMutator`, `QueryFetcher`, `SubscriptionConnection`, `SubscriptionConnector`, `SubscriptionHandlers`, `UseMutationResult`, `UseQueryOptions`, `UseQueryResult`, `UseSubscriptionOptions`, `UseSubscriptionResult` |

## @angarika/websocket

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `WsSocket`, `upgradeWebSockets`, `websocket` | `WebSocketOptions`, `WebSocketRuntimeOptions`, `WsSocketOptions` |

## create-angarika

bin-only пакет: публичного библиотечного API нет.
