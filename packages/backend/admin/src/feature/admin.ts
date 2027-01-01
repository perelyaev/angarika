import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { createMemoryRateLimit, type Context, type RateLimitPort } from '@angarika/core';
import type {
  AdminAuditPort,
  AdminIdempotencyPort,
  AdminMfaPort,
  AdminOutboxPort,
  AdminSessionsPort,
  AdminStoragePort,
  AdminTransactionPort,
  AdminUsersPort,
} from './ports.js';
import {
  ADMIN_API_VERSION,
  ADMIN_CSRF_HEADER,
  VERSION as ADMIN_VERSION,
  type AdminActor,
  type AdminAuditDetails,
  type AdminAuditEvent,
  type AdminAuditPage,
  type AdminAuthenticatedSession,
  type AdminCommandDefinition,
  type AdminErrorCode,
  type AdminIssue,
  type AdminMfaStatus,
  type AdminManifest,
  type AdminPanelDescriptor,
  type AdminResourceDefinition,
  type AdminSessionSummary,
  type AdminSystemInfo,
  type AdminUserSummary,
} from '../index.js';
import { AdminCommandError } from '../index.js';
import { hashAdminPassword, isAdminPasswordHash, verifyAdminPassword } from './password.js';
import { decryptTotpSecret, encryptTotpSecret, isEncryptedTotpSecret } from './totp.js';
import type { SessionLookup } from './session-lookup.js';
import { isAdminRole, type UserRow } from './user-row.js';
import { AdminDeclarations, type AdminResourcePanelOptions } from './declarations.js';
import { AdminCommandExecutor } from './command-executor.js';
import { MESSAGES } from './messages.js';
import { AdminResourceExecutor, type ResourceExecutorDeps } from './resource-executor.js';
import { AdminAuthService, USERNAME_PATTERN } from './auth-service.js';
import { AdminSecurityService } from './security-service.js';
import { isPromiseLike, type MaybePromise } from './maybe-promise.js';

export type { AdminResourcePanelOptions } from './declarations.js';

export interface AdminLoginRateLimitOptions {
  /** Неудачных попыток на IP в окне; по умолчанию 10. */
  readonly maxAttempts?: number;
  /** Размер окна в миллисекундах; по умолчанию 15 минут. */
  readonly windowMs?: number;
}

export interface AdminAppInfo {
  readonly name?: string;
  readonly version?: string;
  readonly buildTime?: string;
}

/** Автоочистка журнала: по возрасту и по количеству записей. */
export interface AdminAuditRetentionOptions {
  /** Удалять записи старше N дней; 0 или отсутствие — не ограничивать. */
  readonly maxAgeDays?: number;
  /** Хранить не больше N последних записей; 0 или отсутствие — не ограничивать. */
  readonly maxRows?: number;
}

export interface AdminSqliteStorageOptions {
  readonly databasePath: string;
  readonly busyTimeoutMs: number;
  readonly ownerId: string;
  readonly ownerUsername: string;
  readonly secureCookies: boolean;
  readonly sessionTtlMs: number;
  readonly auditRetention?: AdminAuditRetentionOptions;
  readonly now: () => number;
}

export interface AdminOptions {
  /**
   * Результат hashAdminPassword; пароль в открытом виде не принимается.
   * Нужен только для первого запуска: дальше хеш хранится в SQLite и меняется
   * из админки. Обязателен, если в базе ещё нет учётных данных.
   */
  readonly passwordHash?: string;
  /** Идентификатор единственного владельца в аудите; по умолчанию `owner`. */
  readonly ownerId?: string;
  /** Логин владельца при первом запуске; по умолчанию `owner`. */
  readonly ownerUsername?: string;
  /** Файл SQLite для сессий и аудита; по умолчанию `:memory:`. */
  readonly databasePath?: string;
  /** Полные origin'ы админ-консоли, например `https://admin.angarika.ru`. */
  readonly allowedOrigins: readonly string[];
  /** Secure у cookie сессии; по умолчанию true. Ослаблять только для loopback dev. */
  readonly secureCookies?: boolean;
  /** Время жизни серверной сессии; по умолчанию 12 часов. */
  readonly sessionTtlMs?: number;
  readonly loginRateLimit?: AdminLoginRateLimitOptions;
  /**
   * Хранилище счётчиков перебора. По умолчанию bounded memory-лимитер,
   * который не вытесняет заблокированные ключи; для нескольких инстансов
   * передайте Redis-адаптер (`createRedisRateLimit`).
   */
  readonly rateLimiter?: RateLimitPort;
  /** Явный список capability владельца; по умолчанию — все объявленные команды/панели. */
  readonly capabilities?: readonly string[];
  readonly app?: AdminAppInfo;
  readonly busyTimeoutMs?: number;
  /** Инъекция часов для детерминированных тестов. */
  readonly now?: () => Date;
  /** Диагностика неожиданных ошибок; секреты и тело запроса сюда не передаются. */
  readonly onError?: (error: unknown, requestId: string) => void;
  /** Минимальная длина нового пароля; по умолчанию 12. */
  readonly passwordPolicy?: { readonly minLength?: number };
  /**
   * Ключ AES-256-GCM для секретов TOTP: 32 байта в base64/base64url или hex.
   * Без ключа секреты лежат в SQLite открытым текстом (как и раньше).
   */
  readonly totpSecretKey?: string | Uint8Array;
  /** Пределы хранения журнала аудита; очистка идёт на старте и при записи. */
  readonly auditRetention?: AdminAuditRetentionOptions;
  /** Outbox для событий успешных команд; сбой записи не ломает команду. */
  readonly outbox?: AdminOutboxPort;
  /** Идемпотентность команд по заголовку `idempotency-key`. */
  readonly idempotency?: AdminIdempotencyPort;
  /** TTL записи идемпотентности; по умолчанию 24 часа. */
  readonly idempotencyTtlMs?: number;
  /**
   * Внешний набор хранилищ вместо встроенного SQLite: PostgreSQL, memory или
   * собственный адаптер. При передаче `databasePath` игнорируется, а `close()`
   * не закрывает чужие соединения.
   */
  readonly storage?: AdminStoragePort;
  /**
   * Фабрика встроенного SQLite-хранилища. Нужна, когда `storage` не задан:
   * admin не импортирует `node:sqlite`, поэтому хост передаёт
   * `createSqliteAdminStorage` из `@angarika/sqlite`.
   */
  readonly sqliteStorage?: (options: AdminSqliteStorageOptions) => AdminStoragePort;
  /**
   * Транзакционная граница для составных операций. По умолчанию — SQLite
   * `BEGIN IMMEDIATE`; для внешнего хранилища передайте свой UnitOfWork.
   */
  readonly transaction?: AdminTransactionPort;
}

const DEFAULT_OWNER_ID = 'owner';
const MAX_RATE_ENTRIES = 4_096;
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_RATE_MAX_ATTEMPTS = 10;
const DEFAULT_RATE_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const DEFAULT_PASSWORD_MIN_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 1024;
/** Как часто проверять пределы журнала при записи, не на каждом событии. */
const DEFAULT_OWNER_USERNAME = 'owner';
const ROLE_CAPABILITIES: Readonly<Record<string, readonly string[]>> = {
  editor: [
    'content.read',
    'content.write',
    'blocks.read',
    'blocks.write',
    'media.read',
    'media.write',
    'settings.read',
    'audit.read',
    'system.read',
  ],
  viewer: [
    'content.read',
    'blocks.read',
    'media.read',
    'settings.read',
    'audit.read',
    'system.read',
  ],
};
const API_HEADERS: readonly (readonly [string, string])[] = [
  ['cache-control', 'no-store'],
  ['x-content-type-options', 'nosniff'],
  ['referrer-policy', 'no-referrer'],
  ['x-frame-options', 'DENY'],
];

const STATUS_BY_CODE: Record<AdminErrorCode, number> = {
  invalid_credentials: 401,
  unauthenticated: 401,
  session_expired: 401,
  forbidden: 403,
  csrf_failed: 403,
  origin_failed: 403,
  validation_error: 400,
  invalid_input: 400,
  conflict: 409,
  command_failed: 400,
  not_found: 404,
  method_not_allowed: 405,
  rate_limited: 429,
  internal_error: 500,
};

type ResponseHeader = readonly [string, string];

/**
 * Серверный runtime Admin API: сессии, команды, манифест и аудит.
 *
 * Один владелец без ролей; capability уже проверяются на каждой команде,
 * поэтому позже можно добавить других акторов без переделки контракта.
 */
/**
 * Встроенное SQLite-хранилище по умолчанию: `@angarika/sqlite` — необязательный
 * peer admin. Если пакета нет, хост обязан передать `options.storage` или
 * `options.sqliteStorage`.
 */
function loadSqliteStorage(): (options: AdminSqliteStorageOptions) => AdminStoragePort {
  return (storageOptions) => {
    let factory: ((options: AdminSqliteStorageOptions) => AdminStoragePort) | undefined;
    try {
      const sqlite = createRequire(import.meta.url)('@angarika/sqlite') as {
        readonly createSqliteAdminStorage?: (
          options: AdminSqliteStorageOptions,
        ) => AdminStoragePort;
      };
      factory = sqlite.createSqliteAdminStorage;
    } catch {
      factory = undefined;
    }
    if (factory === undefined) {
      throw new TypeError(
        'Admin: установите @angarika/sqlite или передайте options.storage / options.sqliteStorage',
      );
    }
    return factory(storageOptions);
  };
}

export class Admin {
  readonly #storage: AdminStoragePort;
  readonly #transactionPort: AdminTransactionPort;
  readonly #now: () => Date;
  readonly #onError: ((error: unknown, requestId: string) => void) | undefined;
  readonly #ownerId: string;
  readonly #ownerUsername: string;
  readonly #allowedOrigins: ReadonlySet<string>;
  readonly #passwordMinLength: number;
  readonly #totpKey: Buffer | undefined;
  readonly #rateMaxAttempts: number;
  readonly #rateWindowMs: number;
  readonly #fixedCapabilities: readonly string[] | undefined;
  readonly #appName: string;
  readonly #appVersion: string;
  readonly #buildTime: string | undefined;
  readonly #startedAt: string;
  readonly #startedMs: number;
  readonly #declarations = new AdminDeclarations({ maxPasswordLength: MAX_PASSWORD_LENGTH });
  readonly #rateLimiter: RateLimitPort;
  readonly #auditStore: AdminAuditPort;
  readonly #sessions: AdminSessionsPort;
  readonly #mfa: AdminMfaPort;
  readonly #users: AdminUsersPort;
  readonly #executor: AdminCommandExecutor;
  readonly #resourceExecutor: AdminResourceExecutor;
  readonly #auth: AdminAuthService;
  readonly #security: AdminSecurityService;
  /**
   * Готовность стартовой инициализации (владелец + prune по retention).
   * При синхронных SQLite-хранилищах она завершается ещё в конструкторе,
   * при будущих async-портах — до первого публичного вызова.
   */
  readonly #ready: Promise<void>;
  #closed = false;

  constructor(options: AdminOptions) {
    if (options.passwordHash !== undefined && !isAdminPasswordHash(options.passwordHash)) {
      throw new TypeError(
        'createAdmin: passwordHash должен быть результатом hashAdminPassword (формат scrypt)',
      );
    }
    if (typeof options.allowedOrigins !== 'object' || options.allowedOrigins.length === 0) {
      throw new TypeError('createAdmin: allowedOrigins должен содержать хотя бы один origin');
    }
    const allowedOrigins = new Set<string>();
    for (const origin of options.allowedOrigins) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new TypeError(`createAdmin: некорректный origin ${origin}`);
      }
      if (parsed.origin === 'null' || parsed.origin !== origin.replace(/\/$/u, '')) {
        throw new TypeError(
          `createAdmin: origin должен быть вида https://host без пути: ${origin}`,
        );
      }
      allowedOrigins.add(parsed.origin);
    }

    const ownerId = options.ownerId ?? DEFAULT_OWNER_ID;
    if (ownerId.trim() === '') throw new TypeError('createAdmin: ownerId не может быть пустым');
    const ownerUsername = options.ownerUsername ?? DEFAULT_OWNER_USERNAME;
    if (!USERNAME_PATTERN.test(ownerUsername)) {
      throw new TypeError(
        'createAdmin: ownerUsername должен быть lower-case логином 3..32 символов',
      );
    }
    const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs <= 0) {
      throw new RangeError('createAdmin: sessionTtlMs должен быть положительным целым');
    }
    const rateMaxAttempts = options.loginRateLimit?.maxAttempts ?? DEFAULT_RATE_MAX_ATTEMPTS;
    const rateWindowMs = options.loginRateLimit?.windowMs ?? DEFAULT_RATE_WINDOW_MS;
    if (!Number.isSafeInteger(rateMaxAttempts) || rateMaxAttempts <= 0) {
      throw new RangeError('createAdmin: maxAttempts должен быть положительным целым');
    }
    if (!Number.isSafeInteger(rateWindowMs) || rateWindowMs <= 0) {
      throw new RangeError('createAdmin: windowMs должен быть положительным целым');
    }
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
      throw new RangeError('createAdmin: busyTimeoutMs должен быть неотрицательным целым');
    }
    if (options.capabilities !== undefined) {
      for (const capability of options.capabilities) {
        if (capability.trim() === '') {
          throw new TypeError('createAdmin: capability не может быть пустой строкой');
        }
      }
    }
    const passwordMinLength = options.passwordPolicy?.minLength ?? DEFAULT_PASSWORD_MIN_LENGTH;
    if (
      !Number.isSafeInteger(passwordMinLength) ||
      passwordMinLength < 8 ||
      passwordMinLength > MAX_PASSWORD_LENGTH
    ) {
      throw new RangeError(
        `createAdmin: minLength пароля должен быть целым 8..${String(MAX_PASSWORD_LENGTH)}`,
      );
    }
    const auditRetention = options.auditRetention;
    if (auditRetention !== undefined) {
      const maxAgeDays = auditRetention.maxAgeDays;
      const maxRows = auditRetention.maxRows;
      if (maxAgeDays !== undefined && (!Number.isSafeInteger(maxAgeDays) || maxAgeDays < 0)) {
        throw new RangeError('createAdmin: auditRetention.maxAgeDays должен быть целым ≥ 0');
      }
      if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 0)) {
        throw new RangeError('createAdmin: auditRetention.maxRows должен быть целым ≥ 0');
      }
    }

    this.#ownerId = ownerId;
    this.#ownerUsername = ownerUsername;
    this.#allowedOrigins = allowedOrigins;
    this.#passwordMinLength = passwordMinLength;
    this.#totpKey =
      options.totpSecretKey === undefined ? undefined : parseTotpKey(options.totpSecretKey);
    this.#rateMaxAttempts = rateMaxAttempts;
    this.#rateWindowMs = rateWindowMs;
    // По умолчанию — bounded memory-лимитер с той же шкалой времени, что у
    // admin (`now`): иначе детерминированные тесты не смогут сдвигать окно.
    this.#rateLimiter =
      options.rateLimiter ??
      createMemoryRateLimit({
        maxKeys: MAX_RATE_ENTRIES,
        protectBlocked: true,
        now: () => this.#now().getTime(),
      });
    this.#fixedCapabilities =
      options.capabilities === undefined ? undefined : [...options.capabilities];
    this.#appName = options.app?.name ?? 'Angarika application';
    this.#appVersion = options.app?.version ?? 'unknown';
    this.#buildTime = options.app?.buildTime;
    this.#now = options.now ?? (() => new Date());
    this.#onError = options.onError;
    const executorDeps: ResourceExecutorDeps = {
      outbox: options.outbox,
      idempotency: options.idempotency,
      ...(options.idempotencyTtlMs === undefined
        ? {}
        : { idempotencyTtlMs: options.idempotencyTtlMs }),
      now: () => this.#now(),
      isAllowedOrigin: (ctx) => this.#isAllowedOrigin(ctx),
      lookupSession: (ctx) => this.#lookupSession(ctx),
      unauthorized: (ctx, lookup) => this.#unauthorized(ctx, lookup),
      actorFor: (actorId) => this.#actorFor(actorId),
      can: (actor, capability) => this.#can(actor, capability),
      csrfMatches: (ctx, expected) => this.#csrfMatches(ctx, expected),
      reportError: (error, requestId) => {
        this.#reportError(error, requestId);
      },
      audit: (now, actorId, commandId, requestId, result, errorCode, details) =>
        this.#audit(now, actorId, commandId, requestId, result, errorCode, details),
      internalError: (ctx, error, now, actorId, command, audited) =>
        this.#internalError(ctx, error, now, actorId, command, audited),
      success: (ctx, data) => this.#success(ctx, data),
      error: (ctx, code, message, errorOptions) => this.#error(ctx, code, message, errorOptions),
      resourceFor: (id) => this.#declarations.resource(id),
    };
    this.#executor = new AdminCommandExecutor(executorDeps);
    this.#resourceExecutor = new AdminResourceExecutor(executorDeps);
    const now = this.#now();
    this.#startedMs = now.getTime();
    this.#startedAt = now.toISOString();

    if (options.storage !== undefined) {
      // Внешнее хранилище: SQLite не открываем и чужие соединения не закрываем.
      this.#storage = options.storage;
      this.#users = options.storage.users;
      this.#auditStore = options.storage.audit;
      this.#sessions = options.storage.sessions;
      this.#mfa = options.storage.mfa;
      this.#transactionPort = options.transaction ?? {
        run: (work) => work(),
      };
    } else {
      // Встроенный SQLite приходит из @angarika/sqlite: admin не импортирует
      // node:sqlite и не держит собственную схему.
      const storage = (options.sqliteStorage ?? loadSqliteStorage())({
        databasePath: options.databasePath ?? ':memory:',
        busyTimeoutMs,
        ownerId: this.#ownerId,
        ownerUsername: this.#ownerUsername,
        secureCookies: options.secureCookies !== false,
        sessionTtlMs,
        ...(auditRetention === undefined ? {} : { auditRetention }),
        now: () => this.#now().getTime(),
      });

      this.#storage = storage;
      this.#users = storage.users;
      this.#auditStore = storage.audit;
      this.#sessions = storage.sessions;
      this.#mfa = storage.mfa;
      this.#transactionPort = options.transaction ?? {
        run: (work) => work(),
      };
    }
    this.#auth = new AdminAuthService({
      ownerUsername: this.#ownerUsername,
      rateMaxAttempts: this.#rateMaxAttempts,
      rateWindowMs: this.#rateWindowMs,
      rateLimiter: this.#rateLimiter,
      mfa: this.#mfa,
      now: () => this.#now(),
      isAllowedOrigin: (ctx) => this.#isAllowedOrigin(ctx),
      lookupSession: (ctx) => this.#lookupSession(ctx),
      unauthorized: (ctx, lookup) => this.#unauthorized(ctx, lookup),
      actorFor: (actorId) => this.#actorFor(actorId),
      csrfMatches: (ctx, expected) => this.#csrfMatches(ctx, expected),
      readUser: (id) => this.#readUser(id),
      readUserByName: (username) => this.#readUserByName(username),
      updatePasswordHash: (id, passwordHash) => this.#users.updatePasswordHash(id, passwordHash),
      deleteSession: (tokenHash) => this.#sessions.delete(tokenHash),
      clearSessionCookie: () => this.#sessions.clearCookie(),
      createSession: (ctx, nowMs, actorId) => this.#createSession(ctx, nowMs, actorId),
      createMfaChallenge: (nowMs, actorId) => this.#createMfaChallenge(nowMs, actorId),
      auditBestEffort: (now, actorId, commandId, requestId, result, errorCode, details) =>
        this.#auditBestEffort(now, actorId, commandId, requestId, result, errorCode, details),
      success: (ctx, data, headers) => this.#success(ctx, data, headers),
      error: (ctx, code, message, errorOptions) => this.#error(ctx, code, message, errorOptions),
    });
    this.#security = new AdminSecurityService({
      appName: this.#appName,
      passwordMinLength: this.#passwordMinLength,
      totpKey: this.#totpKey,
      mfa: this.#mfa,
      now: () => this.#now(),
      requireUser: (id) => this.#requireUser(id),
      checkNewPassword: (newPassword, currentPassword) =>
        this.#checkNewPassword(newPassword, currentPassword),
      verifyPassword: (password, hash) => verifyAdminPassword(password, hash),
      hashPassword: (password) => hashAdminPassword(password),
      updatePasswordHash: (id, passwordHash) => this.#users.updatePasswordHash(id, passwordHash),
      revokeOtherSessions: (actorId, sessionId) => this.#sessions.revokeOthers(actorId, sessionId),
      deleteMfaChallenges: (actorId) => this.#deleteMfaChallenges(actorId),
      transaction: (work) => this.#transaction(work),
    });
    this.#ready = this.#initializeSafely(options.passwordHash, auditRetention);

    this.registerPanel({
      kind: 'system',
      id: 'system',
      title: 'О системе',
      capability: 'system.read',
      order: 900,
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Регистрирует объявленную команду; дубли и невалидные id отклоняются. */
  registerCommand<Input, Output>(definition: AdminCommandDefinition<Input, Output>): this {
    this.#assertOpen();
    this.#declarations.registerCommand(definition);
    return this;
  }

  /**
   * Проверяет, что панели ссылаются только на зарегистрированные команды.
   * Вызывается хостом после всех регистраций: строка-ссылка не должна
   * превращаться в молчаливо неработающую кнопку.
   */
  assertCommandWiring(): void {
    this.#assertOpen();
    this.#declarations.assertCommandWiring();
  }

  /**
   * Регистрирует read-only ресурс и его панель-список.
   * Доменный run возвращает только публичные DTO; фильтры и лимиты валидирует схема.
   */
  registerResource<Query, Item>(
    definition: AdminResourceDefinition<Query, Item>,
    options: AdminResourcePanelOptions = {},
  ): this {
    this.#assertOpen();
    this.#declarations.registerResource(definition, options);
    return this;
  }

  /** Регистрирует навигационную панель; отдаётся в манифесте по capability. */
  registerPanel(panel: AdminPanelDescriptor): this {
    this.#assertOpen();
    this.#declarations.registerPanel(panel);
    return this;
  }

  /** Последние записи аудита, новые первыми; фильтры и cursor применяются в SQL. */
  async listAudit(
    options: {
      readonly limit?: number;
      readonly before?: number;
      readonly result?: 'ok' | 'error';
      readonly commandId?: string;
      readonly actorUsername?: string;
    } = {},
  ): Promise<AdminAuditPage> {
    this.#assertOpen();
    await this.#ready;
    const page = await this.#auditStore.list(options);
    return {
      items: page.items as readonly AdminAuditEvent[],
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    // Внешнее хранилище закрывает владелец; ошибка закрытия не должна
    // всплывать из синхронного close().
    const closing = this.#storage.close?.();
    if (closing !== undefined) void Promise.resolve(closing).catch(() => undefined);
  }

  /** Активные сессии пользователя, новые первыми; `current` — сессия запроса. */
  async listSessions(
    actorId: string | undefined,
    currentSessionId?: string,
  ): Promise<readonly AdminSessionSummary[]> {
    this.#assertOpen();
    await this.#ready;
    return (await this.#sessions.list(actorId, currentSessionId)) as readonly AdminSessionSummary[];
  }

  /**
   * Отзывает одну сессию по публичному id. `actorId` ограничивает отзыв
   * своими сессиями; владелец может отозвать любую (`actorId = undefined`).
   */
  async revokeSession(sessionId: string, actorId?: string): Promise<{ readonly removed: number }> {
    this.#assertOpen();
    await this.#ready;
    return { removed: await this.#revokeSession(sessionId, actorId) };
  }

  /** Завершает все сессии пользователя, включая текущую. */
  async revokeAllSessions(actorId: string): Promise<{ readonly removed: number }> {
    this.#assertOpen();
    await this.#ready;
    return { removed: await this.#sessions.revokeAll(actorId) };
  }

  /**
   * Меняет пароль владельца: проверяет текущий, применяет политику и
   * отзывает остальные сессии. Хеш хранится в SQLite, а не только в env.
   */
  /**
   * Меняет пароль владельца: проверяет текущий, применяет политику и
   * отзывает остальные сессии. Хеш хранится в SQLite, а не только в env.
   */
  async changePassword(
    input: { readonly currentPassword: string; readonly newPassword: string },
    options: { readonly sessionId?: string | undefined; readonly actorId: string },
  ): Promise<{ readonly sessionsRevoked: number; readonly updatedAt: string }> {
    this.#assertOpen();
    await this.#ready;
    return this.#security.changePassword(input, options);
  }

  /** Минимальная длина пароля, объявленная в манифесте панели безопасности. */
  get passwordMinLength(): number {
    return this.#passwordMinLength;
  }

  /** Все пользователи консоли: владелец, редакторы и наблюдатели. */
  async listUsers(): Promise<readonly AdminUserSummary[]> {
    this.#assertOpen();
    await this.#ready;
    const rows = await this.#users.list();
    return rows.map((row) => this.#userSummary(row));
  }

  /** Создаёт пользователя с ролью; пароль сразу хешируется. */
  async createUser(
    input: { readonly username: string; readonly password: string; readonly role: string },
    actorId: string,
  ): Promise<AdminUserSummary> {
    this.#assertOpen();
    await this.#ready;
    const username = input.username.trim().toLowerCase();
    if (!USERNAME_PATTERN.test(username)) {
      throw new AdminCommandError('validation_error', 'Проверьте логин', {
        issues: [
          {
            path: ['username'],
            message: 'Логин: 3..32 символа, lower-case латиница, цифры, точка, _, -',
          },
        ],
      });
    }
    const role = input.role;
    if (!isAdminRole(role)) {
      throw new AdminCommandError('validation_error', 'Неизвестная роль', {
        issues: [{ path: ['role'], message: 'Допустимо: owner, editor, viewer' }],
      });
    }
    if ((await this.#readUserByName(username)) !== undefined) {
      throw new AdminCommandError('conflict', `Логин ${username} уже занят`);
    }
    const problem = this.#checkNewPassword(input.password, '');
    if (problem !== null) {
      throw new AdminCommandError('validation_error', 'Пароль не подходит', {
        issues: [{ path: ['password'], message: problem }],
      });
    }
    const passwordHash = await hashAdminPassword(input.password);
    const id = randomBytes(12).toString('base64url');
    await this.#users.insert({
      id,
      username,
      passwordHash,
      role,
      createdAt: this.#now().toISOString(),
      createdBy: actorId,
    });
    return this.#userSummary(await this.#requireUser(id));
  }

  /** Меняет роль; последнего владельца разжаловать нельзя. */
  async setUserRole(
    input: { readonly id: string; readonly role: string },
    actorId: string,
  ): Promise<AdminUserSummary> {
    this.#assertOpen();
    await this.#ready;
    const user = await this.#requireUser(input.id);
    if (!isAdminRole(input.role)) {
      throw new AdminCommandError('validation_error', 'Неизвестная роль', {
        issues: [{ path: ['role'], message: 'Допустимо: owner, editor, viewer' }],
      });
    }
    if (user.role === 'owner' && input.role !== 'owner' && (await this.#users.ownerCount()) <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя снять роль с последнего владельца');
    }
    if (user.id === actorId && input.role !== 'owner' && (await this.#users.ownerCount()) <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя понизить себя: вы последний владелец');
    }
    await this.#users.updateRole(user.id, input.role);
    return this.#userSummary(await this.#requireUser(user.id));
  }

  /** Включает и выключает пользователя; выключение сразу гасит его сессии. */
  async setUserDisabled(
    input: { readonly id: string; readonly disabled: boolean },
    actorId: string,
  ): Promise<AdminUserSummary> {
    this.#assertOpen();
    await this.#ready;
    const user = await this.#requireUser(input.id);
    if (user.id === actorId && input.disabled) {
      throw new AdminCommandError('conflict', 'Нельзя отключить себя');
    }
    if (user.role === 'owner' && input.disabled && (await this.#users.ownerCount()) <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя отключить последнего владельца');
    }
    await this.#users.updateDisabled(user.id, input.disabled ? this.#now().toISOString() : null);
    if (input.disabled) {
      await this.#sessions.revokeAll(user.id);
    }
    await this.#deleteMfaChallenges(user.id);
    return this.#userSummary(await this.#requireUser(user.id));
  }

  /** Сбрасывает пароль другого пользователя и завершает его сессии. */
  async resetUserPassword(
    input: { readonly id: string; readonly password: string },
    actorId: string,
  ): Promise<{ readonly revoked: number }> {
    this.#assertOpen();
    await this.#ready;
    const user = await this.#requireUser(input.id);
    if (user.id === actorId) {
      throw new AdminCommandError(
        'conflict',
        'Свой пароль меняйте в разделе «Безопасность»: нужен текущий',
      );
    }
    const problem = this.#checkNewPassword(input.password, '');
    if (problem !== null) {
      throw new AdminCommandError('validation_error', 'Пароль не подходит', {
        issues: [{ path: ['password'], message: problem }],
      });
    }
    const passwordHash = await hashAdminPassword(input.password);
    await this.#users.updatePasswordHash(user.id, passwordHash);
    const revoked = await this.#sessions.revokeAll(user.id);
    await this.#deleteMfaChallenges(user.id);
    return { revoked };
  }

  /** Состояние второго фактора: включён, ожидает подтверждения или выключен. */
  async mfaStatus(actorId: string): Promise<AdminMfaStatus> {
    this.#assertOpen();
    await this.#ready;
    return this.#security.mfaStatus(actorId);
  }

  /** Создаёт секрет и возвращает otpauth-ссылку; включение — после confirm. */
  async startMfaEnrollment(
    actorId: string,
  ): Promise<{ readonly secret: string; readonly otpauthUrl: string }> {
    this.#assertOpen();
    await this.#ready;
    return this.#security.startMfaEnrollment(actorId);
  }

  /** Подтверждает секрет кодом из приложения и выдаёт резервные коды. */
  async confirmMfaEnrollment(
    input: { readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): Promise<{ readonly recoveryCodes: readonly string[]; readonly enabledAt: string }> {
    this.#assertOpen();
    await this.#ready;
    return this.#security.confirmMfaEnrollment(input, now, actorId, sessionId);
  }

  /** Выключает 2FA: нужен и пароль, и действующий код (TOTP или резервный). */
  async disableMfa(
    input: { readonly password: string; readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): Promise<{ readonly disabled: true }> {
    this.#assertOpen();
    await this.#ready;
    return this.#security.disableMfa(input, now, actorId, sessionId);
  }

  /**
   * Удаляет старые записи аудита: по возрасту и/или оставляя N последних.
   * Без аргументов применяет `auditRetention` из настроек.
   */
  async pruneAudit(
    options: { readonly olderThanDays?: number; readonly maxRows?: number } = {},
  ): Promise<number> {
    this.#assertOpen();
    await this.#ready;
    return await this.#auditStore.prune(options);
  }

  /** Выгрузка аудита по фильтрам, по возрастанию id; лимит до 5000 записей. */
  async exportAudit(
    options: {
      readonly since?: string;
      readonly until?: string;
      readonly commandId?: string;
      readonly result?: 'ok' | 'error';
      readonly actorUsername?: string;
      readonly limit?: number;
    } = {},
  ): Promise<readonly AdminAuditEvent[]> {
    this.#assertOpen();
    await this.#ready;
    return (await this.#auditStore.export(options)) as readonly AdminAuditEvent[];
  }

  #checkNewPassword(newPassword: string, currentPassword: string): string | null {
    if (newPassword.length < this.#passwordMinLength) {
      return `Пароль должен быть не короче ${String(this.#passwordMinLength)} символов`;
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      return `Пароль должен быть не длиннее ${String(MAX_PASSWORD_LENGTH)} символов`;
    }
    if (newPassword.trim() === '') return 'Пароль не может состоять из пробелов';
    if (newPassword === currentPassword) return 'Новый пароль совпадает с текущим';
    return null;
  }

  async #readUser(id: string): Promise<UserRow | undefined> {
    const row = await this.#users.read(id);
    return row === undefined ? undefined : await this.#openUser(row);
  }

  async #readUserByName(username: string): Promise<UserRow | undefined> {
    const row = await this.#users.readByName(username);
    return row === undefined ? undefined : await this.#openUser(row);
  }

  /**
   * Секрет TOTP хранится зашифрованным, если задан ключ. Открытый текст из
   * старых баз шифруется лениво при первом чтении; без ключа всё как раньше.
   */
  async #openUser(row: UserRow): Promise<UserRow> {
    const stored = row.totp_secret;
    if (stored === null) return row;
    if (!isEncryptedTotpSecret(stored)) {
      if (this.#totpKey === undefined) return row;
      const changes = await this.#users.replaceTotpSecretIfUnchanged(
        row.id,
        stored,
        encryptTotpSecret(stored, this.#totpKey),
      );
      // Между SELECT и UPDATE другой процесс мог выключить/перезаписать MFA:
      // не воскрешаем старый секрет, а перечитываем строку.
      if (changes === 0) return (await this.#readUser(row.id)) ?? { ...row, totp_secret: null };
      return row;
    }
    if (this.#totpKey === undefined) {
      this.#reportError(
        new Error('Admin: TOTP-секрет зашифрован, но totpSecretKey не задан'),
        'totp-key',
      );
      return { ...row, totp_secret: null };
    }
    const plain = decryptTotpSecret(stored, this.#totpKey);
    if (plain === null) {
      this.#reportError(
        new Error('Admin: не удалось расшифровать TOTP-секрет (ключ не тот?)'),
        'totp-key',
      );
      return { ...row, totp_secret: null };
    }
    return { ...row, totp_secret: plain };
  }

  async #requireUser(actorId: string): Promise<UserRow> {
    const user = await this.#readUser(actorId);
    if (user === undefined) throw new AdminCommandError('not_found', 'Пользователь не найден');
    return user;
  }

  async #deleteMfaChallenges(actorId: string): Promise<number> {
    return await this.#mfa.deleteForActor(actorId);
  }

  async #createSession(
    ctx: Context,
    nowMs: number,
    actorId: string,
  ): Promise<{
    readonly session: AdminAuthenticatedSession;
    readonly headers: readonly ResponseHeader[];
  }> {
    const prior = await this.#lookupSession(ctx);
    const created = await this.#sessions.create({
      actorId,
      nowMs,
      ...(prior.kind === 'valid' ? { priorTokenHash: prior.tokenHash } : {}),
      ip: ctx.ip ?? null,
      userAgent: ctx.header('user-agent'),
    });
    return {
      session: {
        authenticated: true,
        actor: await this.#actorFor(actorId),
        csrfToken: created.csrfToken,
        expiresAt: created.expiresAt,
      },
      headers: [['set-cookie', created.cookie]],
    };
  }

  async #createMfaChallenge(
    nowMs: number,
    actorId: string,
  ): Promise<{ readonly token: string; readonly expiresAt: string }> {
    return await this.#mfa.create(actorId, nowMs);
  }

  /**
   * Отзыв сессии: хранилище сообщает код ошибки строкой (адаптер не
   * импортирует admin), здесь он превращается в `AdminCommandError`.
   */
  async #revokeSession(sessionId: string, actorId?: string): Promise<number> {
    try {
      return await this.#sessions.revokeOne(sessionId, actorId);
    } catch (error) {
      const code = (error as { readonly code?: unknown }).code;
      if (code === 'not_found' || code === 'invalid_input') {
        throw new AdminCommandError(code, (error as Error).message);
      }
      throw error;
    }
  }

  async #transaction<T>(work: () => MaybePromise<T>): Promise<T> {
    return await this.#transactionPort.run(async () => await work());
  }

  #initializeSafely(
    passwordHash: string | undefined,
    auditRetention: AdminAuditRetentionOptions | undefined,
  ): Promise<void> {
    const ready = Promise.resolve(this.#initialize(passwordHash, auditRetention)).then(
      () => undefined,
    );
    // Ошибка асинхронной инициализации не должна стать unhandled rejection,
    // если хост после неё не вызовет ни одного метода.
    void ready.catch(() => undefined);
    return ready;
  }

  #initialize(
    passwordHash: string | undefined,
    auditRetention: AdminAuditRetentionOptions | undefined,
  ): MaybePromise<void> {
    const bootstrapped = this.#bootstrapOwner(passwordHash);
    if (isPromiseLike(bootstrapped)) {
      return bootstrapped.then(() => this.#pruneAtStartup(auditRetention));
    }
    return this.#pruneAtStartup(auditRetention);
  }

  #pruneAtStartup(auditRetention: AdminAuditRetentionOptions | undefined): MaybePromise<void> {
    if (auditRetention === undefined) return;
    const pruned = this.#auditStore.prune();
    if (isPromiseLike(pruned)) return pruned.then(() => undefined);
    return;
  }

  #bootstrapOwner(passwordHash: string | undefined): MaybePromise<void> {
    const count = this.#users.count();
    if (isPromiseLike(count)) {
      return count.then((usersCount) => this.#insertOwnerIfEmpty(usersCount, passwordHash));
    }
    return this.#insertOwnerIfEmpty(count, passwordHash);
  }

  #insertOwnerIfEmpty(usersCount: number, passwordHash: string | undefined): MaybePromise<void> {
    if (usersCount > 0) return;
    if (passwordHash === undefined) {
      throw new Error(
        'createAdmin: в базе нет пользователей — передайте passwordHash для первого запуска',
      );
    }
    return this.#users.insert({
      id: this.#ownerId,
      username: this.#ownerUsername,
      passwordHash,
      role: 'owner',
      createdAt: this.#startedAt,
      createdBy: this.#ownerId,
    });
  }

  /** @internal HTTP-обработчик GET /api/session. */
  async handleSession(ctx: Context): Promise<Response> {
    await this.#ready;
    return this.#auth.handleSession(ctx);
  }

  /** @internal HTTP-обработчик POST /api/session. */
  async handleLogin(ctx: Context): Promise<Response> {
    await this.#ready;
    return this.#auth.handleLogin(ctx);
  }

  /** @internal HTTP-обработчик POST /api/session/mfa: второй шаг входа. */
  async handleMfa(ctx: Context): Promise<Response> {
    await this.#ready;
    return this.#auth.handleMfa(ctx);
  }

  /** @internal HTTP-обработчик DELETE /api/session. */
  async handleLogout(ctx: Context): Promise<Response> {
    await this.#ready;
    return this.#auth.handleLogout(ctx);
  }

  /** @internal HTTP-обработчик GET /api/manifest. */
  async handleManifest(ctx: Context): Promise<Response> {
    await this.#ready;
    const lookup = await this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);
    return this.#success(ctx, this.#manifestFor(await this.#actorFor(lookup.actorId)));
  }

  /** @internal HTTP-обработчик GET /api/system. */
  async handleSystem(ctx: Context): Promise<Response> {
    await this.#ready;
    const lookup = await this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);
    const actor = await this.#actorFor(lookup.actorId);
    if (!this.#can(actor, 'system.read')) {
      return this.#error(ctx, 'forbidden', MESSAGES.forbidden);
    }
    const now = this.#now();
    const info: AdminSystemInfo = {
      apiVersion: ADMIN_API_VERSION,
      adminVersion: ADMIN_VERSION,
      appName: this.#appName,
      appVersion: this.#appVersion,
      ...(this.#buildTime === undefined ? {} : { buildTime: this.#buildTime }),
      startedAt: this.#startedAt,
      now: now.toISOString(),
      uptimeMs: Math.max(0, now.getTime() - this.#startedMs),
      health: 'ok',
    };
    return this.#success(ctx, info);
  }

  /** @internal HTTP-обработчик POST /api/commands/:id. */
  async handleCommand(ctx: Context): Promise<Response> {
    await this.#ready;
    const commandId = ctx.params.id ?? '';
    const command = this.#declarations.command(commandId);
    if (command === undefined) {
      return this.#error(ctx, 'not_found', `Неизвестная команда ${commandId}`);
    }
    return this.#executor.execute(ctx, command);
  }

  /** @internal HTTP-обработчик POST /api/resources/:id/list. */
  async handleResourceList(ctx: Context): Promise<Response> {
    await this.#ready;
    return this.#resourceExecutor.execute(ctx);
  }

  /** @internal JSON 404/405 для неизвестных /api/* маршрутов. */
  handleApiFallback(ctx: Context): Response {
    const path = ctx.path;
    const known =
      path === '/api/session' ||
      path === '/api/session/mfa' ||
      path === '/api/manifest' ||
      path === '/api/system' ||
      path.startsWith('/api/commands/') ||
      path.startsWith('/api/resources/');
    if (known) {
      return this.#error(ctx, 'method_not_allowed', MESSAGES.method_not_allowed);
    }
    return this.#error(ctx, 'not_found', MESSAGES.not_found);
  }

  async #internalError(
    ctx: Context,
    error: unknown,
    now: Date,
    actorId: string,
    command: AdminCommandDefinition<unknown>,
    mutates: boolean,
  ): Promise<Response> {
    this.#reportError(error, ctx.requestId);
    if (mutates) {
      try {
        await this.#audit(now, actorId, command.id, ctx.requestId, 'error', 'internal_error');
      } catch (auditError) {
        this.#reportError(auditError, ctx.requestId);
      }
    }
    return this.#error(ctx, 'internal_error', MESSAGES.internal_error);
  }

  #reportError(error: unknown, requestId: string): void {
    if (this.#onError === undefined) return;
    try {
      this.#onError(error, requestId);
    } catch {
      // Ошибка диагностического хука не должна подменять исходный ответ.
    }
  }

  #unauthorized(
    ctx: Context,
    lookup: Exclude<SessionLookup, { readonly kind: 'valid' }>,
  ): Response {
    const code = lookup.kind === 'expired' ? 'session_expired' : 'unauthenticated';
    const headers: ResponseHeader[] =
      lookup.kind === 'none' ? [] : [['set-cookie', this.#sessions.clearCookie()]];
    return this.#error(ctx, code, MESSAGES[code], { headers });
  }

  async #actorFor(actorId: string): Promise<AdminActor> {
    const user = await this.#readUser(actorId);
    if (user?.disabled_at !== null) {
      return { id: actorId, capabilities: [] };
    }
    return { id: actorId, capabilities: this.#actorCapabilities(user.role) };
  }

  #declaredCapabilities(): readonly string[] {
    return this.#declarations.declaredCapabilities();
  }

  #actorCapabilities(role: string): readonly string[] {
    const declared = this.#declaredCapabilities();
    // Явный список — это ограничение владельца; роли editor/viewer всегда
    // получают только пересечение объявленного и разрешённого роли.
    if (role === 'owner') {
      return this.#fixedCapabilities !== undefined ? [...this.#fixedCapabilities] : declared;
    }
    const allowed = ROLE_CAPABILITIES[role];
    if (allowed === undefined) return [];
    return declared.filter((capability) => allowed.includes(capability));
  }

  #can(actor: AdminActor, capability: string | undefined): boolean {
    if (capability === undefined) return true;
    return actor.capabilities.includes('*') || actor.capabilities.includes(capability);
  }

  #manifestFor(actor: AdminActor): AdminManifest {
    return this.#declarations.manifestFor(actor, (current, capability) =>
      this.#can(current, capability),
    );
  }

  /** Сводка пользователя: одинаково для SQLite-хранилища и внешнего порта. */
  #userSummary(row: {
    readonly id: string;
    readonly username: string;
    readonly role: string;
    readonly disabled_at: string | null;
    readonly created_at: string;
    readonly created_by: string;
    readonly totp_enabled_at: string | null;
  }): AdminUserSummary {
    return {
      id: row.id,
      username: row.username,
      role: isAdminRole(row.role) ? row.role : 'viewer',
      disabled: row.disabled_at !== null,
      createdAt: row.created_at,
      createdBy: row.created_by,
      mfaEnabled: row.totp_enabled_at !== null,
    };
  }

  async #lookupSession(ctx: Context): Promise<SessionLookup> {
    const lookup = await this.#sessions.lookupFromCookieHeader(ctx.header('cookie'));
    if (lookup.kind !== 'valid') return lookup as SessionLookup;
    const actorId = lookup.actorId ?? '';
    const tokenHash = lookup.tokenHash ?? '';
    const user = await this.#readUser(actorId);
    if (user?.disabled_at !== null) {
      // Отключённый пользователь теряет доступ немедленно.
      await this.#sessions.delete(tokenHash);
      return { kind: 'invalid' };
    }
    return {
      kind: 'valid',
      actorId,
      csrfToken: lookup.csrfToken ?? '',
      expiresAt: lookup.expiresAt ?? '',
      tokenHash,
      sessionId: lookup.sessionId ?? '',
    };
  }

  #isAllowedOrigin(ctx: Context): boolean {
    const origin = ctx.header('origin');
    return origin !== null && this.#allowedOrigins.has(origin);
  }

  #csrfMatches(ctx: Context, expected: string): boolean {
    const provided = ctx.header(ADMIN_CSRF_HEADER);
    if (provided === null) return false;
    return safeEqual(provided, expected);
  }

  async #audit(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): Promise<void> {
    await this.#auditStore.append({
      at: now,
      actorId,
      commandId,
      requestId,
      result,
      ...(errorCode === undefined ? {} : { errorCode }),
      ...(details === undefined ? {} : { details }),
    });
  }

  /** Аудит не должен ломать вход: ошибка записи уходит в onError. */
  async #auditBestEffort(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): Promise<void> {
    try {
      await this.#audit(now, actorId, commandId, requestId, result, errorCode, details);
    } catch (error) {
      this.#reportError(error, requestId);
    }
  }

  #success(ctx: Context, data: unknown, extraHeaders: readonly ResponseHeader[] = []): Response {
    return ctx.json(
      { ok: true, apiVersion: ADMIN_API_VERSION, data },
      { headers: toHeaders([...API_HEADERS, ...extraHeaders]) },
    );
  }

  #error(
    ctx: Context,
    code: AdminErrorCode,
    message: string,
    options: {
      readonly issues?: readonly AdminIssue[];
      readonly headers?: readonly ResponseHeader[];
    } = {},
  ): Response {
    const error = {
      code,
      message,
      ...(options.issues === undefined ? {} : { issues: options.issues }),
      requestId: ctx.requestId,
    };
    return ctx.json(
      { ok: false, apiVersion: ADMIN_API_VERSION, error },
      {
        status: STATUS_BY_CODE[code],
        headers: toHeaders([...API_HEADERS, ...(options.headers ?? [])]),
      },
    );
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('Admin: runtime уже закрыт');
  }
}

export function createAdmin(options: AdminOptions): Admin {
  return new Admin(options);
}

/** 32 байта в base64/base64url или hex; иначе — понятная ошибка на старте. */
function parseTotpKey(value: string | Uint8Array): Buffer {
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    if (bytes.length !== 32) {
      throw new TypeError('createAdmin: totpSecretKey должен быть 32 байта');
    }
    return bytes;
  }
  const text = value.trim();
  const bytes = /^[0-9a-fA-F]{64}$/u.test(text)
    ? Buffer.from(text, 'hex')
    : Buffer.from(text.replaceAll('-', '+').replaceAll('_', '/'), 'base64');
  if (bytes.length !== 32) {
    throw new TypeError(
      'createAdmin: totpSecretKey должен быть 32 байта в base64/base64url или hex',
    );
  }
  return bytes;
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

function toHeaders(pairs: readonly (readonly [string, string])[]): [string, string][] {
  return pairs.map(([key, value]) => [key, value]);
}
