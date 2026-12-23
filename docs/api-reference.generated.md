# Публичные точки входа (сгенерировано)

Файл собран из `scripts/public-api.golden.json`: runtime-экспорты сняты
с собранных dist-входов, type-only имена — из `.d.ts`. Не редактируйте
вручную; перегенерируйте `node scripts/api-reference.mjs --update`.

## @angarika/auth

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `createJwtAuth`, `decodeBase64Url`, `encodeBase64Url`, `signJwt`, `verifyJwt` | `JwtAuthOptions`, `JwtSignOptions`, `JwtVerifyOptions` |

## @angarika/cli

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `CliError`, `CommandRegistry`, `ConfigNotFoundError`, `ExitCode`, `UsageError`, `contractVersion`, `defineCommand`, `defineConfig`, `runCli` | `AngarikaConfig`, `AngarikaDatabaseConfig`, `AngarikaDoctorConfig`, `AngarikaGeneratorsConfig`, `AngarikaQueueConfig`, `AppLike`, `ArgSpec`, `Command`, `CommandContext`, `ExitCodeValue`, `GuardInfoIR`, `LoadedApp`, `LoadedConfig`, `OpenApiInfoConfig`, `OptionSpec`, `ParsedOptions`, `RouteIR`, `RunCliOptions`, `ToJsonSchema` |

## @angarika/client

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `generateClient`, `writeClient` | `ClientOptions` |

## @angarika/core

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `App`, `AsyncSchemaError`, `Context`, `HttpError`, `MemoryRateLimit`, `Metrics`, `REQUEST_ID_PATTERN`, `Router`, `SEND_BACKPRESSURED`, `SEND_CLOSED`, `SEND_OK`, `SchemaIssuesError`, `VERSION`, `cors`, `createApp`, `createMemoryRateLimit`, `createRequestId`, `defaultMessages`, `defineFeature`, `errorCodes`, `installCors`, `isLogLevel`, `isValidCloseCode`, `logLevelWeight`, `nullLogger`, `operationIdOf`, `rateLimit`, `requireAuth`, `requireRole`, `runMiddleware`, `schemaIssuesError`, `toErrorResponse`, `toRawErrorResponse` | `AuthPort`, `CloseCode`, `CorsOptions`, `ErrorCode`, `FeatureDefinition`, `FeatureHealth`, `FeatureHealthStatus`, `FeatureHttpRoute`, `FeatureInstance`, `FeatureMigration`, `FeatureRoute`, `FeatureWebSocketRoute`, `Guard`, `GuardInfo`, `Handler`, `Handshake`, `HeadersLike`, `JsonSchema`, `LogFields`, `LogLevel`, `LoggerPort`, `Match`, `MemoryRateLimitOptions`, `Messages`, `MessagesOverride`, `Middleware`, `Next`, `Params`, `Principal`, `RateLimitMiddlewareOptions`, `RateLimitOptions`, `RateLimitPort`, `RateLimitResult`, `RawBody`, `RawResponse`, `RedirectStatus`, `RequestLike`, `RequestMetricsPort`, `RouteInfo`, `RouteMethod`, `RouteOptions`, `RouteSchemas`, `SchemaIssues`, `SendStatus`, `SocketHandler`, `SocketLike`, `StandardSchemaV1`, `TypedRouteContext`, `UpgradeAccept`, `UpgradeDecision`, `UpgradeReject`, `ValidatorPort`, `WebSocketMessageSchemas`, `WebSocketPort` |

## @angarika/db

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `ChecksumMismatchError`, `DuplicateMigrationError`, `MemoryQueue`, `MemoryStorage`, `MigrationError`, `MigrationExecutionError`, `MigrationFileError`, `MigrationNameError`, `MigrationOrderError`, `MigrationRunner`, `MissingDownMigrationError`, `QueueAckError`, `SeedExecutionError`, `checksumOf`, `createMemoryQueue`, `createMemoryStorage`, `discoverMigrations`, `discoverSeeds`, `normalizeSql` | `AtLeastOnceQueuePort`, `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `DeadLetterQueuePort`, `MemoryQueueOptions`, `MemoryStorageOptions`, `MigrateOptions`, `MigrateResult`, `Migration`, `MigrationDriver`, `MigrationRecord`, `MigrationRunnerOptions`, `MigrationState`, `MigrationStatus`, `MigrationStatusValue`, `MigrationStep`, `MigrationStore`, `QueueConsumeOptions`, `QueueConsumer`, `QueueEnqueueOptions`, `QueueErrorHandler`, `QueueHandler`, `QueuePort`, `QueueProducerPort`, `QueueStats`, `QueueTask`, `RollbackOptions`, `RollbackResult`, `Seed`, `SeedOptions`, `SeedResult`, `StoragePort`, `StorageSetOptions` |
| `./feature` | `createQueueWorkerFeature` | `QueueWorkerFeatureDeps` |

## @angarika/hub

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `createHub`, `createLocalBroker` | `BrokerPort`, `Hub`, `HubHistoryRecord`, `HubOptions`, `HubStoragePort` |
| `./feature` | `createHubFeature` | `HubFeatureDeps`, `HubFeatureWebSocketOptions` |

## @angarika/mail

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `SmtpError`, `SmtpMail`, `createSmtpMail` | `MailMessage`, `MailPort`, `SmtpMailOptions` |

## @angarika/mcp

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MCP_PROTOCOL_VERSION`, `RpcError`, `createMcpServer`, `generateTools`, `serveStdio` | `JsonSchema`, `McpOptions`, `McpServer`, `McpServerOptions`, `ToolDefinition` |

## @angarika/node

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `nodeCrypto`, `resolvePath`, `serve`, `serveStatic`, `startMetricsServer`, `stderrLogger` | `CryptoPort`, `HealthOptions`, `ListenHandle`, `ListenOptions`, `ListenStats`, `MetricsServer`, `ResolveResult`, `ServeStaticOptions`, `ShutdownOptions`, `ShutdownResult`, `SocketState`, `StderrLoggerOptions`, `UpgradeContext`, `UpgradeListener` |
| `./testing` | `createHttpContractApp`, `describeHttpTransportContract` | `HttpTransportFactory`, `HttpTransportHarness` |

## @angarika/openapi

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `generateOpenApi` | `JsonSchema`, `OpenApiDocument`, `OpenApiInfo`, `OpenApiOptions`, `OpenApiServer` |

## @angarika/pwa

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `DEFAULT_BLOCKED_HEADERS`, `DEFAULT_NETWORK_ONLY`, `REQUEST_ID_PATTERN`, `buildManifest`, `buildServiceWorker`, `createMemoryOfflineStore`, `createOfflineQueue`, `openIndexedDbOfflineStore`, `openOfflineQueue` | `CacheMode`, `CacheRoute`, `LockManagerLike`, `NewMutation`, `OfflineListOptions`, `OfflineMethod`, `OfflineMutationInput`, `OfflineMutationRecord`, `OfflineQueue`, `OfflineQueueOptions`, `OfflineQueueRuntimeOptions`, `OfflineStatus`, `OfflineStore`, `OpenOfflineQueueOptions`, `PwaIcon`, `PwaManifestConfig`, `ReplayResult`, `ServiceWorkerOptions` |
| `./cli` | `PWA_APP_REGISTRATION`, `PWA_CHECK_SCRIPT`, `PWA_DEPENDENCY_RANGE`, `PWA_ROUTES`, `PWA_TSX_RANGE`, `pwaFiles` | — |

## @angarika/react

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `AngarikaProvider`, `useAngarika`, `useMutation`, `useQuery`, `useSubscription` | `AngarikaProviderProps`, `MutationMutator`, `QueryFetcher`, `SubscriptionConnection`, `SubscriptionConnector`, `SubscriptionHandlers`, `UseMutationResult`, `UseQueryOptions`, `UseQueryResult`, `UseSubscriptionOptions`, `UseSubscriptionResult` |

## @angarika/render

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `PageBuildError`, `createPageHandler`, `normalizeSearchText` | `CreatePageHandlerOptions`, `LoadedPageModule`, `MarkdownPageModule`, `PageCacheMode`, `PageDataContext`, `PageDebugInfo`, `PageHandler`, `PageHandlerContext`, `PageHandlerInput`, `PageHandlerResult`, `PageLayoutModule`, `PageLayoutProps`, `PageModule`, `PageRender`, `PageRoute`, `PageValidation` |
| `./build-pages` | `PAGE_MANIFEST_FILE`, `buildPages`, `renderMarkdown`, `watchPages` | `BuildPagesApi`, `BuildPagesOptions`, `LoadEsbuild`, `PageBuildEntry`, `PageBuildKind`, `PageBuildManifest`, `WatchPagesOptions` |

## @angarika/sqlite

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `CannotRequeueError`, `DlqNotFoundError`, `MIGRATIONS_TABLE`, `SqliteMigrationStore`, `SqliteQueue`, `SqliteStorage`, `createMigrationStore`, `createQueue`, `createStorage` | `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `SqliteMigrationStoreOptions`, `SqliteQueueOptions`, `SqliteQueueStats`, `SqliteStorageOptions` |

## @angarika/testing

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `MemoryMail`, `MemoryMigrationStore`, `MemorySocket`, `MemoryTransport`, `createMemoryMail`, `createMemoryMigrationStore`, `describeAtLeastOnceQueueContract`, `describeDeadLetterQueueContract`, `describeMailContract`, `describeMigrationStoreContract`, `describeQueuePortContract`, `describeRateLimitContract`, `describeStorageContract` | `AtLeastOnceQueueHarness`, `AtLeastOnceQueueInstance`, `ClockLike`, `CreateOptions`, `DeadLetterEntryLike`, `DeadLetterPageLike`, `DeadLetterQueueHarness`, `DeadLetterQueueInstance`, `MailContractFactory`, `MailContractHarness`, `MailMessageLike`, `MailPortLike`, `MemoryMailOptions`, `MigrationDriverLike`, `MigrationRecordLike`, `MigrationStoreContractOptions`, `MigrationStoreLike`, `QueueConsumerLike`, `QueueHarness`, `QueueInstance`, `QueuePortFactory`, `QueuePortLike`, `QueueStatsLike`, `QueueTaskLike`, `RateLimitContractOptions`, `StorageContractOptions`, `UpgradeResult` |

## @angarika/ui

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `Alert`, `AlertDescription`, `AlertTitle`, `Badge`, `Button`, `Card`, `CardContent`, `CardDescription`, `CardFooter`, `CardHeader`, `CardTitle`, `Dialog`, `DialogClose`, `DialogContent`, `DialogDescription`, `DialogFooter`, `DialogHeader`, `DialogTitle`, `DialogTrigger`, `DropdownMenu`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuTrigger`, `FormControl`, `FormDescription`, `FormField`, `FormLabel`, `FormMessage`, `Input`, `Label`, `Separator`, `Skeleton`, `Spinner`, `Textarea`, `ToastProvider`, `cn`, `useToast` | `AlertProps`, `AlertVariant`, `BadgeProps`, `BadgeVariant`, `ButtonProps`, `ButtonSize`, `ButtonVariant`, `CardDescriptionProps`, `CardProps`, `CardTitleProps`, `DialogProps`, `DropdownMenuProps`, `FormControlProps`, `FormFieldProps`, `InputProps`, `LabelProps`, `SeparatorProps`, `SkeletonProps`, `SpinnerProps`, `TextareaProps`, `ToastOptions`, `ToastProviderProps`, `ToastVariant` |
| `./cli` | `UI_DIR`, `uiFiles` | — |

## @angarika/websocket

| Подпуть | Runtime | Типы |
| --- | --- | --- |
| `.` | `WsSocket`, `websocket` | `WebSocketOptions`, `WebSocketRuntimeOptions`, `WsSocketOptions` |
| `./testing` | `createWebSocketContractApp`, `describeWebSocketTransportContract` | `WsConnectionLike`, `WsTransportFactory`, `WsTransportHarness` |

## create-angarika

bin-only пакет: публичного библиотечного API нет.
