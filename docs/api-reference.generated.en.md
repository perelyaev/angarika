# Public API (generated)

Generated from `scripts/public-api.golden.json`: runtime exports are read
from built dist entries, type-only names from `.d.ts`. Do not edit by
hand; regenerate with `node scripts/api-reference.mjs --update`.

## @angarika/admin

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `ADMIN_API_VERSION`, `ADMIN_CSRF_HEADER`, `ADMIN_SESSION_COOKIE`, `AdminCommandError`, `VERSION`, `assertAdminSchema`, `defineAdminCommand`, `defineAdminResource`, `describeAdminCommand`, `isAdminErrorCode`, `validateResourceFields`, `validateResourceFilters` | `AdminActor`, `AdminAnonymousSession`, `AdminAuditDetail`, `AdminAuditDetails`, `AdminAuditEvent`, `AdminAuditPage`, `AdminAuthenticatedSession`, `AdminBadgeTone`, `AdminBlockCatalogItem`, `AdminBlockField`, `AdminBlockFieldOption`, `AdminBlocksPanelDescriptor`, `AdminCommandContext`, `AdminCommandDefinition`, `AdminCommandErrorCode`, `AdminCommandInfo`, `AdminContentField`, `AdminContentPanelCommands`, `AdminContentPanelDescriptor`, `AdminErrorBody`, `AdminErrorCode`, `AdminErrorResponse`, `AdminIssue`, `AdminLoginResult`, `AdminManifest`, `AdminMediaItem`, `AdminMediaPanelCommands`, `AdminMediaPanelDescriptor`, `AdminMfaChallenge`, `AdminMfaStatus`, `AdminNavigationItem`, `AdminPanelDescriptor`, `AdminPasswordPolicy`, `AdminResourceDefinition`, `AdminResourceField`, `AdminResourceFieldType`, `AdminResourceFilter`, `AdminResourceFilterOption`, `AdminResourceListDefinition`, `AdminResourceListQuery`, `AdminResourcePage`, `AdminResourcePanelDescriptor`, `AdminResourceRecord`, `AdminResponse`, `AdminRole`, `AdminSchema`, `AdminSchemaIssue`, `AdminSecurityPanelCommands`, `AdminSecurityPanelDescriptor`, `AdminSessionSummary`, `AdminSessionView`, `AdminSettingField`, `AdminSettingsPanelDescriptor`, `AdminSuccessResponse`, `AdminSystemInfo`, `AdminSystemPanelDescriptor`, `AdminUserSummary`, `AdminUsersPanelCommands`, `AdminUsersPanelDescriptor` |
| `./feature` | `Admin`, `buildOtpauthUrl`, `createAdmin`, `createAdminFeature`, `generateTotpSecret`, `hashAdminPassword`, `isAdminPasswordHash`, `registerAuditAdmin`, `registerSecurityAdmin`, `registerSettingsAdmin`, `registerUsersAdmin`, `totpCode`, `verifyAdminPassword` | `AdminAppInfo`, `AdminAuditAppendInput`, `AdminAuditExportQuery`, `AdminAuditPort`, `AdminAuditQuery`, `AdminAuditRetentionOptions`, `AdminCreateSessionInput`, `AdminCreatedMfaChallenge`, `AdminCreatedSession`, `AdminFeatureDeps`, `AdminFeatureOptions`, `AdminIdempotencyPort`, `AdminJsonValue`, `AdminLoginRateLimitOptions`, `AdminMfaChallengeRow`, `AdminMfaPort`, `AdminOptions`, `AdminOutboxPort`, `AdminResourcePanelOptions`, `AdminSessionLookup`, `AdminSessionsPort`, `AdminSessionsView`, `AdminStoragePort`, `AdminTransactionPort`, `AdminUserInsert`, `AdminUserRecord`, `AdminUsersPort`, `AuditAdminOptions`, `SecurityAdminOptions`, `SettingsAdminOptions`, `SettingsUpdateInput`, `UsersAdminOptions` |

## @angarika/approuter

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `AppRouterScanError`, `scanApp` | `AppRoute`, `AppRouteKind`, `AppRouteMethod`, `AppRouterIssue`, `AppRouterIssueCode`, `AppScanResult` |

## @angarika/auth

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `createJwtAuth`, `decodeBase64Url`, `encodeBase64Url`, `signJwt`, `verifyJwt` | `JwtAuthOptions`, `JwtSignOptions`, `JwtVerifyOptions` |

## @angarika/blocks

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `BLOCKS_CONTRACT_VERSION`, `BlockRegistry`, `DEFAULT_BLOCK_LIMITS`, `assertBlockSchema`, `createBlockRegistry`, `defineBlock`, `pageDocumentSchema`, `validateBlockFields`, `validatePageDocument` | `BlockDefinition`, `BlockFieldDescriptor`, `BlockFieldKind`, `BlockFieldOption`, `BlockIssue`, `BlockLimits`, `BlockNode`, `BlockSchema`, `BlockSchemaIssue`, `BlockSchemaResult`, `BlockValidationOptions`, `BlockValidationResult`, `PageDocument` |
| `./client` | `ISLAND_CLEANUP_ERROR_EVENT`, `ISLAND_ERROR_EVENT`, `createIslandRuntime`, `defineIslandHydrator`, `hydrateIslands` | `IslandApi`, `IslandCleanup`, `IslandHandler`, `IslandHydrator`, `IslandRuntime`, `IslandRuntimeOptions` |
| `./react` | `DEFAULT_ISLAND_PROPS_BYTES`, `createReactBlockKit`, `defineIsland` | `IslandComponent`, `IslandDefinition`, `ReactBlockKit` |

## @angarika/cli

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `CliError`, `CommandRegistry`, `ConfigNotFoundError`, `ExitCode`, `UsageError`, `contractVersion`, `defineCommand`, `defineConfig`, `runCli` | `AngarikaConfig`, `AngarikaDatabaseConfig`, `AngarikaDoctorConfig`, `AngarikaGeneratorsConfig`, `AngarikaQueueConfig`, `AppLike`, `ArgSpec`, `Command`, `CommandContext`, `ExitCodeValue`, `GuardInfoIR`, `LoadedApp`, `LoadedConfig`, `OpenApiInfoConfig`, `OptionSpec`, `ParsedOptions`, `RouteIR`, `RunCliOptions`, `ToJsonSchema` |

## @angarika/client

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `generateClient`, `writeClient` | `ClientOptions` |

## @angarika/console

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `CONSOLE_ASSETS_DIR`, `CONSOLE_ASSET_FILES`, `VERSION` | — |

## @angarika/core

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `App`, `AsyncSchemaError`, `Context`, `HttpError`, `MemoryRateLimit`, `Metrics`, `REQUEST_ID_PATTERN`, `Router`, `SEND_BACKPRESSURED`, `SEND_CLOSED`, `SEND_OK`, `SchemaIssuesError`, `VERSION`, `cors`, `createApp`, `createMemoryRateLimit`, `createRequestId`, `defaultMessages`, `defineFeature`, `errorCodes`, `installCors`, `isLogLevel`, `isValidCloseCode`, `logLevelWeight`, `nullLogger`, `operationIdOf`, `rateLimit`, `requireAuth`, `requireRole`, `runMiddleware`, `schemaIssuesError`, `toErrorResponse`, `toRawErrorResponse` | `AuthPort`, `CloseCode`, `CorsOptions`, `ErrorCode`, `FeatureDefinition`, `FeatureHealth`, `FeatureHealthStatus`, `FeatureHttpRoute`, `FeatureInstance`, `FeatureMigration`, `FeatureRoute`, `FeatureWebSocketRoute`, `Guard`, `GuardInfo`, `Handler`, `Handshake`, `HeadersLike`, `JsonSchema`, `LogFields`, `LogLevel`, `LoggerPort`, `Match`, `MemoryRateLimitOptions`, `Messages`, `MessagesOverride`, `Middleware`, `Next`, `Params`, `Principal`, `RateLimitMiddlewareOptions`, `RateLimitOptions`, `RateLimitPort`, `RateLimitResult`, `RawBody`, `RawResponse`, `RedirectStatus`, `RequestLike`, `RequestMetricsPort`, `RouteInfo`, `RouteMethod`, `RouteOptions`, `RouteSchemas`, `SchemaIssues`, `SendStatus`, `SocketHandler`, `SocketLike`, `SpanPort`, `StandardSchemaV1`, `TraceAttributes`, `TracerPort`, `TypedRouteContext`, `UpgradeAccept`, `UpgradeDecision`, `UpgradeReject`, `ValidatorPort`, `WebSocketMessageSchemas`, `WebSocketPort` |

## @angarika/db

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `ChecksumMismatchError`, `DuplicateMigrationError`, `MemoryAuditStore`, `MemoryCredentialStore`, `MemoryIdempotencyStore`, `MemoryMediaStore`, `MemoryOutbox`, `MemoryQueue`, `MemorySessionStore`, `MemoryStorage`, `MemoryUnitOfWork`, `MemoryUserStore`, `MigrationError`, `MigrationExecutionError`, `MigrationFileError`, `MigrationNameError`, `MigrationOrderError`, `MigrationRunner`, `MissingDownMigrationError`, `QueueAckError`, `SeedExecutionError`, `assertQueuePayloadBytes`, `checksumOf`, `createMemoryQueue`, `createMemoryStorage`, `discoverMigrations`, `discoverSeeds`, `normalizeSql` | `AtLeastOnceQueuePort`, `AuditEvent`, `AuditEventInput`, `AuditExportQuery`, `AuditPage`, `AuditPruneOptions`, `AuditQuery`, `AuditStorePort`, `CredentialRecord`, `CredentialStorePort`, `CredentialUpdate`, `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `DeadLetterQueuePort`, `IdempotencyBegin`, `IdempotencyBeginInput`, `IdempotencyCompleteInput`, `IdempotencyRecord`, `IdempotencyStatus`, `IdempotencyStorePort`, `JsonValue`, `MediaQuery`, `MediaRecord`, `MediaStorePort`, `MemoryAuditStoreOptions`, `MemoryOutboxOptions`, `MemoryQueueOptions`, `MemorySessionStoreOptions`, `MemoryStorageOptions`, `MemoryUnitOfWorkOptions`, `MemoryUserStoreOptions`, `MigrateOptions`, `MigrateResult`, `Migration`, `MigrationDriver`, `MigrationRecord`, `MigrationRunnerOptions`, `MigrationState`, `MigrationStatus`, `MigrationStatusValue`, `MigrationStep`, `MigrationStore`, `OutboxMessage`, `OutboxMessageInput`, `OutboxStats`, `OutboxStorePort`, `QueueConsumeOptions`, `QueueConsumer`, `QueueEnqueueOptions`, `QueueErrorHandler`, `QueueHandler`, `QueuePort`, `QueueProducerPort`, `QueueStats`, `QueueTask`, `RollbackOptions`, `RollbackResult`, `Seed`, `SeedOptions`, `SeedResult`, `SessionLookupResult`, `SessionRecord`, `SessionStorePort`, `SessionSummaryRecord`, `StoragePort`, `StorageSetOptions`, `UnitOfWorkContext`, `UnitOfWorkPort`, `UserInsert`, `UserRecord`, `UserRole`, `UserStorePort` |
| `./feature` | `createQueueWorkerFeature` | `QueueWorkerFeatureDeps` |

## @angarika/html

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `escapeHtml`, `html`, `raw`, `renderHtml`, `safeUrl` | `Html`, `SafeUrlOptions` |

## @angarika/hub

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `createHub`, `createLocalBroker` | `BrokerPort`, `Hub`, `HubHistoryRecord`, `HubOptions`, `HubStoragePort` |
| `./feature` | `createHubFeature` | `HubFeatureDeps`, `HubFeatureWebSocketOptions` |

## @angarika/islands

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `ISLAND_ATTRIBUTE`, `ISLAND_PROPS_ATTRIBUTE`, `escapeAttribute`, `islandElement`, `mountIslands` | `IslandComponent`, `IslandContainerLike`, `IslandElementLike`, `IslandElementOptions`, `IslandMountResult`, `IslandProps`, `IslandRegistry`, `MountIslandsOptions` |

## @angarika/mail

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `SmtpError`, `SmtpMail`, `createSmtpMail` | `MailMessage`, `MailPort`, `SmtpMailOptions` |

## @angarika/mcp

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `MCP_PROTOCOL_VERSION`, `RpcError`, `createMcpServer`, `generateTools`, `serveStdio` | `JsonSchema`, `McpOptions`, `McpServer`, `McpServerOptions`, `ToolDefinition` |

## @angarika/node

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `nodeCrypto`, `resolvePath`, `serve`, `serveStatic`, `startMetricsServer`, `stderrLogger`, `stdoutLogger` | `CryptoPort`, `HealthOptions`, `JsonLoggerOptions`, `ListenHandle`, `ListenOptions`, `ListenStats`, `MetricsServer`, `ResolveResult`, `ServeStaticOptions`, `ShutdownOptions`, `ShutdownResult`, `SocketState`, `StderrLoggerOptions`, `StdoutLoggerOptions`, `UpgradeContext`, `UpgradeListener` |
| `./testing` | `createHttpContractApp`, `describeHttpTransportContract` | `HttpTransportFactory`, `HttpTransportHarness` |

## @angarika/openapi

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `generateOpenApi` | `JsonSchema`, `OpenApiDocument`, `OpenApiInfo`, `OpenApiOptions`, `OpenApiServer` |

## @angarika/postgres

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `CannotRequeueError`, `DlqNotFoundError`, `MIGRATIONS_TABLE`, `PostgresAdminStorage`, `PostgresAuditStore`, `PostgresCredentialStore`, `PostgresIdempotencyStore`, `PostgresMediaStore`, `PostgresMigrationStore`, `PostgresOutbox`, `PostgresQueue`, `PostgresSessionStore`, `PostgresStorage`, `PostgresUnitOfWork`, `PostgresUserStore`, `PrismaIdempotencyStore`, `PrismaOutbox`, `PrismaUnitOfWork`, `createPostgresAdminStorage`, `createPostgresAuditStore`, `createPostgresIdempotencyStore`, `createPostgresMediaStore`, `createPostgresMigrationStore`, `createPostgresOutbox`, `createPostgresQueue`, `createPostgresSessionStore`, `createPostgresStorage`, `createPostgresUnitOfWork`, `createPostgresUserStore`, `createPrismaIdempotencyStore`, `createPrismaOutbox`, `createPrismaUnitOfWork`, `postgresIdempotencyOnClient`, `postgresOutboxOnClient`, `prismaIdempotencyInTransaction`, `prismaOutboxInTransaction` | `PostgresAdminStorageOptions`, `PostgresAuditStoreOptions`, `PostgresClient`, `PostgresIdempotencyOptions`, `PostgresMediaStoreOptions`, `PostgresMigrationStoreOptions`, `PostgresOutboxOptions`, `PostgresQueryable`, `PostgresQueueOptions`, `PostgresQueueStats`, `PostgresSessionStoreOptions`, `PostgresStorageOptions`, `PostgresTransactionalPool`, `PostgresUnitOfWorkOptions`, `PostgresUserStoreOptions`, `PrismaClientLike`, `PrismaIdempotencyOptions`, `PrismaOutboxOptions`, `PrismaScopedIdempotency`, `PrismaScopedOutbox`, `PrismaTransactionLike`, `PrismaTransactionOptions`, `PrismaUnitOfWorkContext`, `PrismaUnitOfWorkOptions` |

## @angarika/pwa

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `DEFAULT_BLOCKED_HEADERS`, `DEFAULT_NETWORK_ONLY`, `REQUEST_ID_PATTERN`, `buildManifest`, `buildServiceWorker`, `createMemoryOfflineStore`, `createOfflineQueue`, `openIndexedDbOfflineStore`, `openOfflineQueue` | `CacheMode`, `CacheRoute`, `LockManagerLike`, `NewMutation`, `OfflineListOptions`, `OfflineMethod`, `OfflineMutationInput`, `OfflineMutationRecord`, `OfflineQueue`, `OfflineQueueOptions`, `OfflineQueueRuntimeOptions`, `OfflineStatus`, `OfflineStore`, `OpenOfflineQueueOptions`, `PwaIcon`, `PwaManifestConfig`, `ReplayResult`, `ServiceWorkerOptions` |
| `./cli` | `PWA_APP_REGISTRATION`, `PWA_CHECK_SCRIPT`, `PWA_DEPENDENCY_RANGE`, `PWA_ROUTES`, `PWA_TSX_RANGE`, `pwaFiles` | — |

## @angarika/react

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `AngarikaProvider`, `useAngarika`, `useMutation`, `useQuery`, `useSubscription` | `AngarikaProviderProps`, `MutationMutator`, `QueryFetcher`, `SubscriptionConnection`, `SubscriptionConnector`, `SubscriptionHandlers`, `UseMutationResult`, `UseQueryOptions`, `UseQueryResult`, `UseSubscriptionOptions`, `UseSubscriptionResult` |

## @angarika/redis

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `CannotRequeueError`, `DlqNotFoundError`, `RedisQueue`, `RedisRateLimit`, `RedisStorage`, `createRedisQueue`, `createRedisRateLimit`, `createRedisStorage` | `RedisEvalClient`, `RedisEvalStyle`, `RedisQueueOptions`, `RedisQueueStats`, `RedisRateLimitClient`, `RedisRateLimitOptions`, `RedisStorageOptions` |

## @angarika/render

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `ClientModule`, `NAVIGATION_HEADER`, `NotFoundError`, `PageBuildError`, `RSC_HEADER`, `RedirectError`, `collectClientPlaceholders`, `collectHeadTags`, `createPageHandler`, `createReactRenderer`, `disposeRscPool`, `isNotFoundError`, `isRedirectError`, `isServerActionRef`, `mountAppRouter`, `mountMetadataRoutes`, `normalizeSearchText`, `notFound`, `redirect`, `renderNavigationTree`, `renderRobots`, `renderRscStream`, `renderSitemap`, `renderStaticPages`, `revalidatePath`, `revalidateTag`, `serverAction`, `writeStaticPages` | `AppRouteHandler`, `AppRouteLike`, `ClientModuleProps`, `ClientPlaceholder`, `CreatePageHandlerOptions`, `HeadTag`, `IsrInvalidator`, `LoadedPageModule`, `MarkdownPageModule`, `MountAppRouterOptions`, `NavigationLayoutEntry`, `NavigationTreeOptions`, `PageAction`, `PageActionContext`, `PageCacheMode`, `PageDataContext`, `PageDebugInfo`, `PageErrorProps`, `PageHandler`, `PageHandlerContext`, `PageHandlerInput`, `PageHandlerResult`, `PageLayoutModule`, `PageLayoutProps`, `PageMetadata`, `PageModule`, `PageNotFoundProps`, `PageRender`, `PageRenderer`, `PageRoute`, `PageSourceRoute`, `PageValidation`, `RedirectStatus`, `RenderStaticPagesOptions`, `Robots`, `RobotsRule`, `RscRenderInput`, `ServerActionRef`, `Sitemap`, `SitemapEntry`, `StaticPageResult`, `StaticPageSkipInfo` |
| `./build-pages` | `PAGE_MANIFEST_FILE`, `buildPages`, `clientModuleId`, `hasUseClientDirective`, `renderMarkdown`, `watchPages` | `BuildPagesApi`, `BuildPagesOptions`, `ClientBuildSummary`, `ClientModuleEntry`, `LoadEsbuild`, `PageBuildEntry`, `PageBuildKind`, `PageBuildManifest`, `WatchPagesOptions` |
| `./client` | `NAVIGATION_HEADER`, `mountClientNavigation` | `ClientNavigationHandle`, `ClientNavigationOptions`, `ClientPlaceholder`, `HeadTag`, `NavigateDetail` |
| `./client-modules` | `mountClientModules` | `ClientModuleExports`, `ClientModulesHandle`, `ClientModulesOptions`, `ClientPlaceholder` |
| `./rsc-client` | `RSC_HEADER`, `mountRscNavigation` | `RscNavigationHandle`, `RscNavigationOptions` |

## @angarika/settings

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `MemorySettingsStore`, `SettingsConflictError`, `SettingsValidationError`, `SqliteSettingsStore`, `VERSION`, `createMemorySettingsStore`, `createSettings`, `createSqliteSettingsStore`, `defineSettings`, `describeSettings` | `SettingDefinition`, `Settings`, `SettingsDefinitionMap`, `SettingsFieldInfo`, `SettingsInputKind`, `SettingsIssue`, `SettingsOptions`, `SettingsPatch`, `SettingsSchema`, `SettingsSchemaFailure`, `SettingsSchemaIssue`, `SettingsSchemaResult`, `SettingsSchemaSuccess`, `SettingsSnapshot`, `SettingsStore`, `SettingsStoreRecord`, `SettingsStoreUpdate`, `SettingsStoreWriteResult`, `SettingsUpdateOptions`, `SettingsUpdateResult`, `SettingsValues`, `SqliteSettingsStoreOptions` |

## @angarika/sqlite

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `ADMIN_SCHEMA_VERSION`, `CannotRequeueError`, `DlqNotFoundError`, `MIGRATIONS_TABLE`, `SqliteAdminStorage`, `SqliteAuditStore`, `SqliteCredentialStore`, `SqliteIdempotencyStore`, `SqliteMediaStore`, `SqliteMigrationStore`, `SqliteOutbox`, `SqliteQueue`, `SqliteSessionStore`, `SqliteStorage`, `SqliteUnitOfWork`, `SqliteUserStore`, `createMigrationStore`, `createQueue`, `createSqliteAdminStorage`, `createSqliteAuditStore`, `createSqliteIdempotencyStore`, `createSqliteMediaStore`, `createSqliteOutbox`, `createSqliteSessionStore`, `createSqliteUnitOfWork`, `createSqliteUserStore`, `createStorage`, `openAdminDatabase` | `DeadLetter`, `DeadLetterListOptions`, `DeadLetterPage`, `SqliteAdminStorageOptions`, `SqliteAuditStoreOptions`, `SqliteIdempotencyOptions`, `SqliteMediaStoreOptions`, `SqliteMigrationStoreOptions`, `SqliteOutboxOptions`, `SqliteQueueOptions`, `SqliteQueueStats`, `SqliteSessionStoreOptions`, `SqliteStorageOptions`, `SqliteUnitOfWorkOptions`, `SqliteUserStoreOptions` |

## @angarika/testing

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `MemoryMail`, `MemoryMigrationStore`, `MemorySocket`, `MemoryTransport`, `createMemoryMail`, `createMemoryMigrationStore`, `describeAtLeastOnceQueueContract`, `describeAuditContract`, `describeCredentialContract`, `describeDeadLetterQueueContract`, `describeIdempotencyContract`, `describeMailContract`, `describeMediaContract`, `describeMigrationStoreContract`, `describeOutboxContract`, `describeQueuePortContract`, `describeRateLimitContract`, `describeSessionContract`, `describeStorageContract`, `describeUserContract` | `AtLeastOnceQueueHarness`, `AtLeastOnceQueueInstance`, `AuditContractOptions`, `ClockLike`, `CreateOptions`, `CredentialContractOptions`, `DeadLetterEntryLike`, `DeadLetterPageLike`, `DeadLetterQueueHarness`, `DeadLetterQueueInstance`, `IdempotencyContractOptions`, `MailContractFactory`, `MailContractHarness`, `MailMessageLike`, `MailPortLike`, `MediaContractOptions`, `MemoryMailOptions`, `MigrationDriverLike`, `MigrationRecordLike`, `MigrationStoreContractOptions`, `MigrationStoreLike`, `OutboxContractOptions`, `QueueConsumerLike`, `QueueHarness`, `QueueInstance`, `QueuePortFactory`, `QueuePortLike`, `QueueStatsLike`, `QueueTaskLike`, `RateLimitContractOptions`, `SessionContractOptions`, `StorageContractOptions`, `UpgradeResult`, `UserContractOptions` |

## @angarika/ui

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `Alert`, `AlertDescription`, `AlertDialog`, `AlertDialogClose`, `AlertDialogContent`, `AlertDialogDescription`, `AlertDialogFooter`, `AlertDialogHeader`, `AlertDialogTitle`, `AlertDialogTrigger`, `AlertTitle`, `Avatar`, `AvatarFallback`, `AvatarImage`, `Badge`, `Button`, `Card`, `CardContent`, `CardDescription`, `CardFooter`, `CardHeader`, `CardTitle`, `Checkbox`, `Dialog`, `DialogClose`, `DialogContent`, `DialogDescription`, `DialogFooter`, `DialogHeader`, `DialogTitle`, `DialogTrigger`, `Disclosure`, `DropdownMenu`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuTrigger`, `FormControl`, `FormDescription`, `FormField`, `FormLabel`, `FormMessage`, `Input`, `Label`, `Progress`, `Separator`, `Sheet`, `SheetClose`, `SheetContent`, `SheetDescription`, `SheetFooter`, `SheetHeader`, `SheetTitle`, `SheetTrigger`, `SidebarNav`, `Skeleton`, `Spinner`, `Switch`, `Table`, `TableBody`, `TableCaption`, `TableCell`, `TableFooter`, `TableHead`, `TableHeader`, `TableRow`, `Tabs`, `TabsContent`, `TabsList`, `TabsTrigger`, `Textarea`, `ToastProvider`, `Tooltip`, `TooltipContent`, `TooltipTrigger`, `cn`, `useToast` | `AlertDialogProps`, `AlertProps`, `AlertVariant`, `AvatarImageProps`, `BadgeProps`, `BadgeVariant`, `ButtonProps`, `ButtonSize`, `ButtonVariant`, `CardDescriptionProps`, `CardProps`, `CardTitleProps`, `CheckboxProps`, `DialogProps`, `DisclosureProps`, `DropdownMenuProps`, `FormControlProps`, `FormFieldProps`, `InputProps`, `LabelProps`, `ProgressProps`, `SeparatorProps`, `SheetProps`, `SidebarNavGroup`, `SidebarNavItem`, `SidebarNavProps`, `SkeletonProps`, `SpinnerProps`, `SwitchProps`, `TabsContentProps`, `TabsProps`, `TabsTriggerProps`, `TextareaProps`, `ToastOptions`, `ToastProviderProps`, `ToastVariant` |
| `./cli` | `UI_DIR`, `uiFiles` | — |

## @angarika/websocket

| Subpath | Runtime | Types |
| --- | --- | --- |
| `.` | `WsSocket`, `websocket` | `WebSocketOptions`, `WebSocketRuntimeOptions`, `WsSocketOptions` |
| `./testing` | `createWebSocketContractApp`, `describeWebSocketTransportContract` | `WsConnectionLike`, `WsTransportFactory`, `WsTransportHarness` |

## create-angarika

bin-only package: no public library API.
