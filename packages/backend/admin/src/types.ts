/** Версия провода Admin API. Ломающее изменение — новая версия и handshake. */
export const ADMIN_API_VERSION = 1 as const;

export const ADMIN_SESSION_COOKIE = 'angarika_admin_session';
export const ADMIN_CSRF_HEADER = 'x-csrf-token';

/** Стандартная схема входа; совместима со Standard Schema V1 из ядра. */
export interface AdminSchema<T> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) =>
      | { readonly value: T }
      | { readonly issues: readonly AdminSchemaIssue[] }
      | Promise<{ readonly value: T } | { readonly issues: readonly AdminSchemaIssue[] }>;
  };
}

export interface AdminSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

export interface AdminIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export interface AdminActor {
  readonly id: string;
  readonly capabilities: readonly string[];
}

export type AdminErrorCode =
  | 'invalid_credentials'
  | 'unauthenticated'
  | 'session_expired'
  | 'forbidden'
  | 'csrf_failed'
  | 'origin_failed'
  | 'validation_error'
  | 'invalid_input'
  | 'conflict'
  | 'command_failed'
  | 'not_found'
  | 'method_not_allowed'
  | 'rate_limited'
  | 'internal_error';

export interface AdminErrorBody {
  readonly code: AdminErrorCode;
  readonly message: string;
  readonly issues?: readonly AdminIssue[];
  readonly requestId: string;
}

export interface AdminSuccessResponse<T> {
  readonly ok: true;
  readonly apiVersion: typeof ADMIN_API_VERSION;
  readonly data: T;
}

export interface AdminErrorResponse {
  readonly ok: false;
  readonly apiVersion: typeof ADMIN_API_VERSION;
  readonly error: AdminErrorBody;
}

export type AdminResponse<T> = AdminSuccessResponse<T> | AdminErrorResponse;

export interface AdminAnonymousSession {
  readonly authenticated: false;
}

export interface AdminAuthenticatedSession {
  readonly authenticated: true;
  readonly actor: AdminActor;
  readonly csrfToken: string;
  readonly expiresAt: string;
}

export type AdminSessionView = AdminAnonymousSession | AdminAuthenticatedSession;

/** Первый шаг входа при включённой 2FA: пароль верен, нужен код. */
export interface AdminMfaChallenge {
  readonly authenticated: false;
  readonly mfaRequired: true;
  readonly challengeToken: string;
  readonly expiresAt: string;
}

export type AdminLoginResult = AdminAuthenticatedSession | AdminMfaChallenge;

export interface AdminMfaStatus {
  readonly enabled: boolean;
  readonly enabledAt: string | null;
  readonly recoveryCodesLeft: number;
  /** Секрет создан, но код ещё не подтверждён. */
  readonly pending: boolean;
}

export type AdminRole = 'owner' | 'editor' | 'viewer';

export interface AdminUserSummary {
  readonly id: string;
  readonly username: string;
  readonly role: AdminRole;
  readonly disabled: boolean;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly mfaEnabled: boolean;
}

export interface AdminUsersPanelCommands {
  readonly list: string;
  readonly create: string;
  readonly setRole: string;
  readonly setDisabled: string;
  readonly resetPassword: string;
}

/** Панель владельца: пользователи и роли (owner / editor / viewer). */
export interface AdminUsersPanelDescriptor {
  readonly kind: 'users';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly commands: AdminUsersPanelCommands;
  readonly roles: readonly { readonly value: AdminRole; readonly label: string }[];
  readonly policy: AdminPasswordPolicy;
}

export interface AdminSettingField {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: 'text' | 'textarea' | 'number' | 'boolean' | 'json';
  readonly required: boolean;
  readonly defaultValue: unknown;
}

export interface AdminContentField {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly kind: 'text' | 'textarea';
  readonly required: boolean;
  readonly maxLength: number;
}

export interface AdminContentPanelCommands {
  readonly read: string;
  readonly saveDraft: string;
  readonly publish: string;
  readonly rollback: string;
  readonly history: string;
  readonly preview: string;
  /** Отмена публикации по расписанию; панель скрывает кнопку, если команды нет. */
  readonly cancelSchedule?: string;
}

/** Активная сессия владельца; `id` нужен для отзыва без раскрытия токена. */
export interface AdminSessionSummary {
  readonly id: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly current: boolean;
  readonly ip?: string;
  readonly userAgent?: string;
}

/** Ограничения нового пароля; те же правила проверяет сервер. */
export interface AdminPasswordPolicy {
  readonly minLength: number;
}

export interface AdminSecurityPanelCommands {
  readonly sessions: string;
  readonly changePassword: string;
  readonly revokeSession: string;
  readonly logoutEverywhere: string;
  readonly mfaStatus?: string;
  readonly mfaStart?: string;
  readonly mfaConfirm?: string;
  readonly mfaDisable?: string;
}

/** Панель безопасности: смена пароля и управление сессиями владельца. */
export interface AdminSecurityPanelDescriptor {
  readonly kind: 'security';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly commands: AdminSecurityPanelCommands;
  readonly policy: AdminPasswordPolicy;
}

/** Запись медиатеки: файл уже сохранён, `url` — публичная ссылка. */
export interface AdminMediaItem {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly url: string;
}

export interface AdminMediaPanelCommands {
  readonly list: string;
  readonly upload: string;
  readonly delete: string;
}

/** Панель медиатеки: загрузка изображений и готовые публичные URL. */
export interface AdminMediaPanelDescriptor {
  readonly kind: 'media';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly commands: AdminMediaPanelCommands;
  /** Разрешённые content-type; проверяются и по сигнатуре файла. */
  readonly accept: readonly string[];
  readonly maxBytes: number;
}

/**
 * Панель типизированного контента с черновиком и ревизиями. Поля задаются
 * кодом; UI не умеет создавать произвольные типы и разметку.
 */
export interface AdminContentPanelDescriptor {
  readonly kind: 'content';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly model: string;
  readonly fields: readonly AdminContentField[];
  readonly commands: AdminContentPanelCommands;
  /** Страница предпросмотра на публичном сайте (без token). */
  readonly previewUrl?: string;
  /** Команда цельного предпросмотра страницы (все слои сразу). */
  readonly pagePreviewCommand?: string;
  /**
   * Публикация страницы целиком: тексты и секции одной парой ревизий.
   * `list` возвращает историю, `rollback` принимает `{ publicationId }`.
   */
  readonly page?: {
    readonly publish: string;
    readonly list: string;
    readonly rollback: string;
  };
}

export interface AdminBlockFieldOption {
  readonly value: string;
  readonly label: string;
}

export interface AdminBlockField {
  readonly name: string;
  readonly label: string;
  readonly kind: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'media';
  readonly description?: string;
  readonly required?: boolean;
  readonly maxLength?: number;
  readonly options?: readonly AdminBlockFieldOption[];
}

export interface AdminBlockCatalogItem {
  readonly type: string;
  readonly title: string;
  readonly description?: string;
  readonly fields: readonly AdminBlockField[];
  readonly defaultProps: Readonly<Record<string, unknown>>;
}

/** Панель простого редактора секций: состав, порядок и поля объявленных блоков. */
export interface AdminBlocksPanelDescriptor {
  readonly kind: 'blocks';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly model: string;
  readonly catalog: readonly AdminBlockCatalogItem[];
  readonly commands: AdminContentPanelCommands;
  readonly previewUrl?: string;
  /** Команда цельного предпросмотра страницы (все слои сразу). */
  readonly pagePreviewCommand?: string;
  /** Read-команда медиатеки: включает выбор изображения вместо ручного URL. */
  readonly mediaCommand?: string;
}

export type AdminResourceFieldType =
  'text' | 'code' | 'datetime' | 'badge' | 'boolean' | 'number' | 'json';

export type AdminBadgeTone = 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'danger';

export interface AdminResourceField {
  readonly name: string;
  readonly label: string;
  readonly type: AdminResourceFieldType;
  readonly description?: string;
  /** Подписи значений badge: `ok → успех`. */
  readonly valueLabels?: Readonly<Record<string, string>>;
  /** Тон badge для значения; `danger` консоль рисует красным. */
  readonly tones?: Readonly<Record<string, AdminBadgeTone>>;
}

export interface AdminResourceFilterOption {
  readonly value: string;
  readonly label: string;
}

export interface AdminResourceFilter {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'select';
  readonly options?: readonly AdminResourceFilterOption[];
}

/** Стандартный вход list-ресурса: курсор, размер страницы и разрешённые фильтры. */
export interface AdminResourceListQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly filters?: Readonly<Record<string, string>>;
}

export type AdminResourceRecord = Readonly<Record<string, unknown>>;

export interface AdminResourcePage<Item = AdminResourceRecord> {
  readonly items: readonly Item[];
  readonly nextCursor?: string;
}

export interface AdminResourceListDefinition<Query = unknown, Item = unknown> {
  readonly input: AdminSchema<Query>;
  run(
    query: Query,
    context: AdminCommandContext,
  ): AdminResourcePage<Item> | Promise<AdminResourcePage<Item>>;
}

/**
 * Декларативный доменный ресурс: только публичные DTO и объявленные поля.
 * Список читается через `POST /api/resources/:id/list`, мутации — команды.
 */
export interface AdminResourceDefinition<Query = unknown, Item = unknown> {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly readCapability: string;
  readonly fields: readonly AdminResourceField[];
  readonly filters?: readonly AdminResourceFilter[];
  readonly list: AdminResourceListDefinition<Query, Item>;
}

export interface AdminResourcePanelDescriptor {
  readonly kind: 'resource';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  readonly resource: string;
  readonly fields: readonly AdminResourceField[];
  readonly filters: readonly AdminResourceFilter[];
  /** Read-команда, возвращающая объявленные записи для выгрузки в JSON. */
  readonly exportCommand?: string;
  /** Мутирующая команда очистки старых записей; требует подтверждения в UI. */
  readonly pruneCommand?: string;
}

export interface AdminSettingsPanelDescriptor {
  readonly kind: 'settings';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
  /** Команда чтения значений и версии для формы. */
  readonly readCommand: string;
  /** Команда сохранения значений с expectedVersion. */
  readonly command: string;
  readonly fields: readonly AdminSettingField[];
}

export interface AdminSystemPanelDescriptor {
  readonly kind: 'system';
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  readonly order?: number;
}

export type AdminPanelDescriptor =
  | AdminBlocksPanelDescriptor
  | AdminContentPanelDescriptor
  | AdminMediaPanelDescriptor
  | AdminSecurityPanelDescriptor
  | AdminSettingsPanelDescriptor
  | AdminSystemPanelDescriptor
  | AdminUsersPanelDescriptor
  | AdminResourcePanelDescriptor;

export interface AdminNavigationItem {
  readonly id: string;
  readonly title: string;
  readonly kind: AdminPanelDescriptor['kind'];
  readonly order: number;
}

export interface AdminCommandInfo {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  /** false только у явно объявленных read-команд; по умолчанию true. */
  readonly mutates: boolean;
  readonly danger: boolean;
}

export interface AdminManifest {
  readonly apiVersion: typeof ADMIN_API_VERSION;
  readonly actor: AdminActor;
  readonly navigation: readonly AdminNavigationItem[];
  readonly panels: readonly AdminPanelDescriptor[];
  /** Только команды, которые доступны этому актору. */
  readonly commands: readonly AdminCommandInfo[];
}

export interface AdminSystemInfo {
  readonly apiVersion: typeof ADMIN_API_VERSION;
  readonly adminVersion: string;
  readonly appName: string;
  readonly appVersion: string;
  readonly buildTime?: string;
  readonly startedAt: string;
  readonly now: string;
  readonly uptimeMs: number;
  readonly health: 'ok' | 'degraded' | 'unavailable';
}

export type AdminAuditDetail = string | number | boolean | readonly string[];
/** Только метаданные: значения настроек, пароли и токены сюда не попадают. */
export type AdminAuditDetails = Readonly<Record<string, AdminAuditDetail>>;

export interface AdminAuditEvent {
  readonly id: number;
  readonly at: string;
  readonly actorId: string;
  /** Логин актора на момент записи: id может указывать на удалённого пользователя. */
  readonly actorUsername?: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: AdminErrorCode;
  readonly details?: AdminAuditDetails;
}

export interface AdminAuditPage {
  readonly items: readonly AdminAuditEvent[];
  readonly nextCursor?: number;
}

export interface AdminCommandContext {
  readonly actor: AdminActor;
  readonly requestId: string;
  readonly now: Date;
  /** Публичный id текущей сессии; нужен командам вроде «выйти везде». */
  readonly sessionId?: string;
}

export interface AdminCommandDefinition<Input = undefined, Output = unknown> {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly capability?: string;
  /** По умолчанию команда считается мутирующей и требует CSRF/Origin. */
  readonly mutates?: boolean;
  /** Писать в аудит и read-команду (например, выгрузку журнала). */
  readonly auditRead?: boolean;
  readonly danger?: boolean;
  readonly input?: AdminSchema<Input>;
  run(input: Input, context: AdminCommandContext): Output | Promise<Output>;
  /** Метаданные для аудита успешной мутации; исходный ввод сюда не передаётся. */
  auditDetails?(output: Output): AdminAuditDetails | undefined;
}

export type AdminCommandErrorCode =
  'validation_error' | 'invalid_input' | 'conflict' | 'forbidden' | 'not_found' | 'command_failed';
