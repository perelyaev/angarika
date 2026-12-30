import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isIP } from 'node:net';
import type { Context } from '@angarika/core';
import {
  ADMIN_API_VERSION,
  ADMIN_CSRF_HEADER,
  ADMIN_SESSION_COOKIE,
  VERSION as ADMIN_VERSION,
  type AdminActor,
  type AdminAuditDetails,
  type AdminAuditEvent,
  type AdminAuditPage,
  type AdminAuthenticatedSession,
  type AdminCommandDefinition,
  type AdminErrorCode,
  type AdminIssue,
  type AdminMfaChallenge,
  type AdminMfaStatus,
  type AdminManifest,
  type AdminRole,
  type AdminNavigationItem,
  type AdminPanelDescriptor,
  type AdminResourceDefinition,
  type AdminResourcePanelDescriptor,
  type AdminSchemaIssue,
  type AdminSessionSummary,
  type AdminSessionView,
  type AdminSystemInfo,
  type AdminUserSummary,
} from '../index.js';
import {
  AdminCommandError,
  defineAdminCommand,
  defineAdminResource,
  describeAdminCommand,
  isAdminErrorCode,
  validateResourceFields,
  validateResourceFilters,
} from '../index.js';
import {
  hashAdminPassword,
  isAdminPasswordHash,
  needsAdminPasswordRehash,
  verifyAdminPassword,
} from './password.js';
import {
  buildOtpauthUrl,
  decryptTotpSecret,
  encryptTotpSecret,
  findTotpStep,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  isEncryptedTotpSecret,
  verifyTotp,
} from './totp.js';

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

export interface AdminResourcePanelOptions {
  /** id навигационной панели; по умолчанию id ресурса. */
  readonly id?: string;
  readonly title?: string;
  readonly description?: string;
  readonly order?: number;
  /** Read-команда выгрузки записей в JSON; кнопка появляется в консоли. */
  readonly exportCommand?: string;
  /** Мутирующая команда очистки старых записей; в консоли требует подтверждения. */
  readonly pruneCommand?: string;
}

/** Автоочистка журнала: по возрасту и по количеству записей. */
export interface AdminAuditRetentionOptions {
  /** Удалять записи старше N дней; 0 или отсутствие — не ограничивать. */
  readonly maxAgeDays?: number;
  /** Хранить не больше N последних записей; 0 или отсутствие — не ограничивать. */
  readonly maxRows?: number;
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
}

interface SessionRow {
  readonly id_hash: string;
  readonly id: string | null;
  readonly actor_id: string;
  readonly csrf_token: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_username: string | null;
  readonly command_id: string;
  readonly request_id: string;
  readonly result: string;
  readonly error_code: string | null;
  readonly details_json: string | null;
}

interface SessionSummaryRow {
  readonly id: string | null;
  readonly created_at: string;
  readonly expires_at: string;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

interface CredentialRow {
  readonly password_hash: string;
  readonly totp_secret: string | null;
  readonly totp_enabled_at: string | null;
}

interface UserRow extends CredentialRow {
  readonly id: string;
  readonly username: string;
  readonly role: string;
  readonly disabled_at: string | null;
  readonly created_at: string;
  readonly created_by: string;
}

interface MfaChallengeRow {
  readonly token_hash: string;
  readonly actor_id: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly attempts: number;
}

type SessionLookup =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | {
      readonly kind: 'valid';
      readonly actorId: string;
      readonly csrfToken: string;
      readonly expiresAt: string;
      readonly tokenHash: string;
      readonly sessionId: string;
    };

interface RateEntry {
  count: number;
  resetAt: number;
}

/** Ключ лимитера: IPv6 агрегируется до /64, иначе ротация адресов растит Map. */
function rateIpKey(ip: string): string {
  if (isIP(ip) !== 6) return `ip:${ip}`;
  let normalized: string;
  try {
    // URL парсер приводит IPv6 к канонической compressed-форме; иначе
    // 2001:0db8:: и 2001:db8:: дают разные ключи.
    normalized = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return `ip:${ip.toLowerCase()}`;
  }
  const [head = '', tail = ''] = normalized.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === '' ? [] : tail.split(':');
  const raw = [
    ...left,
    ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
    ...right,
  ];
  const groups = raw.map((group) => group.replace(/^0+/u, '') || '0');
  const ipv4Of = (high: string, low: string): string => {
    const value = (Number.parseInt(high, 16) * 65_536 + Number.parseInt(low, 16)).toString();
    return `ip:${[24, 16, 8, 0].map((shift) => String((Number(value) >>> shift) & 255)).join('.')}`;
  };
  // IPv4-mapped (::ffff:0:0/96) и NAT64 (64:ff9b::/96): встроенный IPv4
  // должен считаться как IPv4, иначе разные клиенты схлопываются в /64.
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    return ipv4Of(groups[6] ?? '0', groups[7] ?? '0');
  }
  if (
    groups[0] === '64' &&
    groups[1] === 'ff9b' &&
    groups.slice(2, 6).every((group) => group === '0')
  ) {
    return ipv4Of(groups[6] ?? '0', groups[7] ?? '0');
  }
  return `ipv6:${groups.slice(0, 4).join(':')}::/64`;
}

const DEFAULT_OWNER_ID = 'owner';
const MAX_RATE_ENTRIES = 4_096;
const RATE_SWEEP_THRESHOLD = 1_024;
/**
 * Валидный scrypt-хеш для ветки «пользователя нет/он отключён».
 *
 * verifyAdminPassword всё равно считает scrypt: иначе время ответа
 * (`29 мс` против `0.7 мс`) выдаёт существование логина.
 */
const DUMMY_PASSWORD_HASH =
  'scrypt$2$131072$8$1$YW5nYXJpa2EtYWRtaW4tZHVtbXktc2FsdA$TGQRFgtnmTHDF-jwrwmV-_-NFdW0RuPZr2TFanV_QR7N6DpZ3dgr52HcC1w9Lo75imq-Q4Ymg-JUBvvXQHCSAA';
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_RATE_MAX_ATTEMPTS = 10;
const DEFAULT_RATE_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const DEFAULT_PANEL_ORDER = 100;
const DEFAULT_PASSWORD_MIN_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 1024;
/** Как часто проверять пределы журнала при записи, не на каждом событии. */
const AUDIT_PRUNE_EVERY = 50;
const ADMIN_SCHEMA_VERSION = 6;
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
const USERNAME_PATTERN = /^[a-z][a-z0-9._-]{2,31}$/u;
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MFA_MAX_ATTEMPTS = 5;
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

const MESSAGES: Record<AdminErrorCode, string> = {
  invalid_credentials: 'Неверный пароль',
  unauthenticated: 'Требуется вход в админку',
  session_expired: 'Сессия истекла — войдите снова',
  forbidden: 'Недостаточно прав',
  csrf_failed: 'Неверный CSRF-токен',
  origin_failed: 'Источник запроса не разрешён',
  validation_error: 'Проверьте поля',
  invalid_input: 'Некорректный вход',
  conflict: 'Данные уже изменены',
  command_failed: 'Команда не выполнена',
  not_found: 'Не найдено',
  method_not_allowed: 'Метод не поддерживается',
  rate_limited: 'Слишком много попыток — попробуйте позже',
  internal_error: 'Внутренняя ошибка сервера',
};

type ResponseHeader = readonly [string, string];

/**
 * Серверный runtime Admin API: сессии, команды, манифест и аудит.
 *
 * Один владелец без ролей; capability уже проверяются на каждой команде,
 * поэтому позже можно добавить других акторов без переделки контракта.
 */
export class Admin {
  readonly #db: DatabaseSync;
  readonly #now: () => Date;
  readonly #onError: ((error: unknown, requestId: string) => void) | undefined;
  readonly #ownerId: string;
  readonly #ownerUsername: string;
  readonly #allowedOrigins: ReadonlySet<string>;
  readonly #secureCookies: boolean;
  readonly #sessionTtlMs: number;
  readonly #passwordMinLength: number;
  readonly #totpKey: Buffer | undefined;
  readonly #rateMaxAttempts: number;
  readonly #rateWindowMs: number;
  readonly #auditRetention: AdminAuditRetentionOptions | undefined;
  readonly #fixedCapabilities: readonly string[] | undefined;
  readonly #appName: string;
  readonly #appVersion: string;
  readonly #buildTime: string | undefined;
  readonly #startedAt: string;
  readonly #startedMs: number;
  readonly #commands = new Map<string, AdminCommandDefinition<unknown>>();
  readonly #panels = new Map<string, AdminPanelDescriptor>();
  readonly #resources = new Map<string, AdminResourceDefinition>();
  readonly #rateEntries = new Map<string, RateEntry>();
  #rateOverflowUntil = 0;
  #auditWrites = 0;
  #closed = false;

  readonly #stmtSessionGet: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtSessionInsert: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtSessionDelete: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtSessionDeleteExpired: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtAuditInsert: ReturnType<DatabaseSync['prepare']>;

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
    this.#secureCookies = options.secureCookies !== false;
    this.#sessionTtlMs = sessionTtlMs;
    this.#passwordMinLength = passwordMinLength;
    this.#totpKey =
      options.totpSecretKey === undefined ? undefined : parseTotpKey(options.totpSecretKey);
    this.#rateMaxAttempts = rateMaxAttempts;
    this.#rateWindowMs = rateWindowMs;
    this.#auditRetention = auditRetention;
    this.#fixedCapabilities =
      options.capabilities === undefined ? undefined : [...options.capabilities];
    this.#appName = options.app?.name ?? 'Angarika application';
    this.#appVersion = options.app?.version ?? 'unknown';
    this.#buildTime = options.app?.buildTime;
    this.#now = options.now ?? (() => new Date());
    this.#onError = options.onError;
    const now = this.#now();
    this.#startedMs = now.getTime();
    this.#startedAt = now.toISOString();

    this.#db = new DatabaseSync(options.databasePath ?? ':memory:');
    try {
      this.#db.exec('PRAGMA journal_mode = WAL');
      this.#db.exec(`PRAGMA busy_timeout = ${String(busyTimeoutMs)}`);
      this.#migrateSchema();
      this.#bootstrapOwner(options.passwordHash);
      if (this.#auditRetention !== undefined) this.pruneAudit();
    } catch (error) {
      this.#db.close();
      throw error;
    }
    this.#stmtSessionGet = this.#db.prepare(
      `SELECT id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent
       FROM _angarika_admin_sessions WHERE id_hash = ?`,
    );
    this.#stmtSessionInsert = this.#db.prepare(
      `INSERT INTO _angarika_admin_sessions
        (id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#stmtSessionDelete = this.#db.prepare(
      'DELETE FROM _angarika_admin_sessions WHERE id_hash = ?',
    );
    this.#stmtSessionDeleteExpired = this.#db.prepare(
      'DELETE FROM _angarika_admin_sessions WHERE expires_at <= ?',
    );
    this.#stmtAuditInsert = this.#db.prepare(
      `INSERT INTO _angarika_admin_audit
        (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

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
    defineAdminCommand(definition);
    // Fail-closed: мутация без capability стала бы доступна любой роли,
    // включая viewer. Для «публичных» чтений capability по-прежнему опционален.
    if (definition.mutates !== false && definition.capability === undefined) {
      throw new TypeError(`Admin: мутирующая команда ${definition.id} требует capability`);
    }
    if (this.#commands.has(definition.id)) {
      throw new TypeError(`Admin: команда ${definition.id} уже зарегистрирована`);
    }
    this.#commands.set(definition.id, definition);
    return this;
  }

  /**
   * Проверяет, что панели ссылаются только на зарегистрированные команды.
   * Вызывается хостом после всех регистраций: строка-ссылка не должна
   * превращаться в молчаливо неработающую кнопку.
   */
  assertCommandWiring(): void {
    this.#assertOpen();
    for (const panel of this.#panels.values()) {
      for (const commandId of panelCommandIds(panel)) {
        if (commandId.trim() === '') continue;
        if (!this.#commands.has(commandId)) {
          throw new TypeError(
            `Admin: панель ${panel.id} ссылается на незарегистрированную команду ${commandId}`,
          );
        }
      }
    }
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
    defineAdminResource(definition);
    if (this.#resources.has(definition.id)) {
      throw new TypeError(`Admin: ресурс ${definition.id} уже зарегистрирован`);
    }
    const panelId = options.id ?? definition.id;
    const description = options.description ?? definition.description;
    const panel: AdminResourcePanelDescriptor = {
      kind: 'resource',
      id: panelId,
      title: options.title ?? definition.title,
      ...(description === undefined ? {} : { description }),
      capability: definition.readCapability,
      order: options.order ?? 500,
      resource: definition.id,
      fields: definition.fields,
      filters: definition.filters ?? [],
      ...(options.exportCommand === undefined ? {} : { exportCommand: options.exportCommand }),
      ...(options.pruneCommand === undefined ? {} : { pruneCommand: options.pruneCommand }),
    };
    this.#resources.set(definition.id, definition);
    try {
      this.registerPanel(panel);
    } catch (error) {
      this.#resources.delete(definition.id);
      throw error;
    }
    return this;
  }

  /** Регистрирует навигационную панель; отдаётся в манифесте по capability. */
  registerPanel(panel: AdminPanelDescriptor): this {
    this.#assertOpen();
    if (!/^[a-z][A-Za-z0-9_-]*$/u.test(panel.id)) {
      throw new TypeError('Admin: id панели должен быть lowerCamel/kebab-идентификатором');
    }
    if (panel.title.trim() === '') throw new TypeError('Admin: title панели не может быть пустым');
    if (this.#panels.has(panel.id)) {
      throw new TypeError(`Admin: панель ${panel.id} уже зарегистрирована`);
    }
    if (panel.capability?.trim() === '') {
      throw new TypeError('Admin: capability панели не может быть пустой');
    }
    if (panel.kind === 'settings') {
      if (!this.#commands.has(panel.command)) {
        throw new TypeError(
          `Admin: панель ${panel.id} ссылается на незарегистрированную команду ${panel.command}`,
        );
      }
      if (panel.fields.length === 0) {
        throw new TypeError(`Admin: у settings-панели ${panel.id} нет полей`);
      }
      const keys = new Set<string>();
      for (const field of panel.fields) {
        if (keys.has(field.key)) {
          throw new TypeError(`Admin: поле ${field.key} повторяется в панели ${panel.id}`);
        }
        keys.add(field.key);
        if (field.label.trim() === '') {
          throw new TypeError(`Admin: поле ${field.key} должно иметь label`);
        }
      }
    }
    if (panel.kind === 'resource') {
      if (panel.resource.trim() === '') {
        throw new TypeError(`Admin: у resource-панели ${panel.id} пустой resource`);
      }
      validateResourceFields(panel.fields);
      validateResourceFilters(panel.filters);
      for (const commandId of [panel.exportCommand, panel.pruneCommand]) {
        if (commandId?.trim() === '') {
          throw new TypeError(`Admin: resource-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'security') {
      const policy = panel.policy;
      if (
        !Number.isSafeInteger(policy.minLength) ||
        policy.minLength < 8 ||
        policy.minLength > MAX_PASSWORD_LENGTH
      ) {
        throw new TypeError(`Admin: у security-панели ${panel.id} некорректный policy.minLength`);
      }
      const commandIds: readonly string[] = [
        panel.commands.sessions,
        panel.commands.changePassword,
        panel.commands.revokeSession,
        panel.commands.logoutEverywhere,
      ];
      for (const commandId of commandIds) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: security-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'blocks' && panel.mediaCommand?.trim() === '') {
      throw new TypeError(`Admin: blocks-панель ${panel.id}: пустая mediaCommand`);
    }
    if (panel.kind === 'blocks' && panel.pagePreviewCommand?.trim() === '') {
      throw new TypeError(`Admin: blocks-панель ${panel.id}: пустая pagePreviewCommand`);
    }
    if (panel.kind === 'content' && panel.pagePreviewCommand?.trim() === '') {
      throw new TypeError(`Admin: content-панель ${panel.id}: пустая pagePreviewCommand`);
    }
    if (panel.kind === 'content' && panel.page !== undefined) {
      for (const commandId of [panel.page.publish, panel.page.list, panel.page.rollback]) {
        if (commandId.trim() === '') {
          throw new TypeError(
            `Admin: content-панель ${panel.id}: пустая команда публикации страницы`,
          );
        }
      }
    }
    if (panel.kind === 'users') {
      if (panel.roles.length === 0) {
        throw new TypeError(`Admin: users-панель ${panel.id}: пустой список ролей`);
      }
      for (const role of panel.roles) {
        if (!isAdminRole(role.value) || role.label.trim() === '') {
          throw new TypeError(`Admin: users-панель ${panel.id}: некорректная роль`);
        }
      }
      const commands: readonly string[] = [
        panel.commands.list,
        panel.commands.create,
        panel.commands.setRole,
        panel.commands.setDisabled,
        panel.commands.resetPassword,
      ];
      for (const commandId of commands) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: users-панель ${panel.id}: пустая команда`);
        }
      }
      if (!Number.isSafeInteger(panel.policy.minLength) || panel.policy.minLength < 8) {
        throw new TypeError(`Admin: users-панель ${panel.id}: некорректный policy.minLength`);
      }
    }
    if (panel.kind === 'media') {
      if (panel.accept.length === 0) {
        throw new TypeError(`Admin: у media-панели ${panel.id} пустой accept`);
      }
      for (const type of panel.accept) {
        if (!/^image\/[a-z0-9.+-]+$/u.test(type)) {
          throw new TypeError(`Admin: media-панель ${panel.id}: некорректный тип ${type}`);
        }
      }
      if (!Number.isSafeInteger(panel.maxBytes) || panel.maxBytes <= 0) {
        throw new TypeError(`Admin: media-панель ${panel.id}: maxBytes должен быть положительным`);
      }
      for (const commandId of [panel.commands.list, panel.commands.upload, panel.commands.delete]) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: media-панель ${panel.id}: пустая команда`);
        }
      }
    }
    if (panel.kind === 'content') {
      if (panel.model.trim() === '') {
        throw new TypeError(`Admin: у content-панели ${panel.id} пустой model`);
      }
      if (panel.fields.length === 0) {
        throw new TypeError(`Admin: у content-панели ${panel.id} нет полей`);
      }
      const keys = new Set<string>();
      for (const field of panel.fields) {
        if (field.key.trim() === '' || field.label.trim() === '') {
          throw new TypeError(`Admin: поле content-панели ${panel.id} должно иметь key и label`);
        }
        if (keys.has(field.key)) {
          throw new TypeError(`Admin: поле ${field.key} повторяется в панели ${panel.id}`);
        }
        keys.add(field.key);
        const kind: string = field.kind;
        if (kind !== 'text' && kind !== 'textarea') {
          throw new TypeError(`Admin: content-поле ${field.key} имеет неизвестный kind`);
        }
        if (!Number.isInteger(field.maxLength) || field.maxLength <= 0) {
          throw new TypeError(`Admin: content-поле ${field.key} должно иметь maxLength > 0`);
        }
      }
      const commandIds: readonly string[] = [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
      ];
      for (const commandId of commandIds) {
        if (commandId.trim() === '') {
          throw new TypeError(`Admin: content-панель ${panel.id}: пустая команда`);
        }
      }
      if (panel.commands.cancelSchedule?.trim() === '') {
        throw new TypeError(`Admin: content-панель ${panel.id}: пустая команда отмены`);
      }
    }
    this.#panels.set(panel.id, panel);
    return this;
  }

  /** Последние записи аудита, новые первыми; фильтры и cursor применяются в SQL. */
  listAudit(
    options: {
      readonly limit?: number;
      readonly before?: number;
      readonly result?: 'ok' | 'error';
      readonly commandId?: string;
      readonly actorUsername?: string;
    } = {},
  ): AdminAuditPage {
    this.#assertOpen();
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Admin: limit аудита должен быть целым от 1 до 100');
    }
    const before = options.before;
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) {
      throw new RangeError('Admin: before должен быть положительным целым id');
    }
    const resultOption: string | undefined = options.result;
    if (resultOption !== undefined && resultOption !== 'ok' && resultOption !== 'error') {
      throw new RangeError('Admin: result аудита должен быть ok или error');
    }
    if (
      options.commandId !== undefined &&
      (typeof options.commandId !== 'string' || options.commandId.trim() === '')
    ) {
      throw new RangeError('Admin: commandId аудита должен быть непустой строкой');
    }
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (before !== undefined) {
      where.push('id < ?');
      values.push(before);
    }
    if (options.result !== undefined) {
      where.push('result = ?');
      values.push(options.result);
    }
    if (options.commandId !== undefined) {
      where.push('command_id = ?');
      values.push(options.commandId);
    }
    if (options.actorUsername !== undefined) {
      where.push('actor_username = ?');
      values.push(options.actorUsername);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, actor_username, command_id, request_id, result, error_code, details_json
           FROM _angarika_admin_audit
           ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
           ORDER BY id DESC LIMIT ?`,
      )
      .all(...values, limit + 1) as unknown as readonly AuditRow[];
    const page = rows.slice(0, limit).map((row) => mapAuditRow(row));
    const last = page[page.length - 1];
    if (rows.length > limit && last !== undefined) {
      return { items: page, nextCursor: last.id };
    }
    return { items: page };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }

  /** Активные сессии пользователя, новые первыми; `current` — сессия запроса. */
  listSessions(
    actorId: string | undefined,
    currentSessionId?: string,
  ): readonly AdminSessionSummary[] {
    this.#assertOpen();
    this.#stmtSessionDeleteExpired.run(this.#now().toISOString());
    const rows = this.#db
      .prepare(
        `SELECT id, created_at, expires_at, ip, user_agent
           FROM _angarika_admin_sessions
          WHERE id IS NOT NULL AND (? IS NULL OR actor_id = ?)
          ORDER BY created_at DESC`,
      )
      .all(actorId ?? null, actorId ?? null) as unknown as readonly SessionSummaryRow[];
    return rows.flatMap((row) => {
      if (row.id === null) return [];
      return [
        {
          id: row.id,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          current: row.id === currentSessionId,
          ...(row.ip === null ? {} : { ip: row.ip }),
          ...(row.user_agent === null ? {} : { userAgent: row.user_agent }),
        },
      ];
    });
  }

  /**
   * Отзывает одну сессию по публичному id. `actorId` ограничивает отзыв
   * своими сессиями; владелец может отозвать любую (`actorId = undefined`).
   */
  revokeSession(sessionId: string, actorId?: string): { readonly removed: number } {
    this.#assertOpen();
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/u.test(sessionId)) {
      throw new AdminCommandError('invalid_input', 'Некорректный id сессии');
    }
    const removed = Number(
      actorId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE id = ?').run(sessionId)
            .changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE id = ? AND actor_id = ?')
            .run(sessionId, actorId).changes,
    );
    if (removed === 0) {
      throw new AdminCommandError('not_found', 'Сессия не найдена или уже завершена');
    }
    return { removed };
  }

  /** Завершает все сессии пользователя, включая текущую. */
  revokeAllSessions(actorId: string): { readonly removed: number } {
    this.#assertOpen();
    return {
      removed: Number(
        this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
          .changes,
      ),
    };
  }

  /**
   * Меняет пароль владельца: проверяет текущий, применяет политику и
   * отзывает остальные сессии. Хеш хранится в SQLite, а не только в env.
   */
  async changePassword(
    input: { readonly currentPassword: string; readonly newPassword: string },
    options: { readonly sessionId?: string | undefined; readonly actorId: string },
  ): Promise<{ readonly sessionsRevoked: number; readonly updatedAt: string }> {
    this.#assertOpen();
    const user = this.#requireUser(options.actorId);
    const currentValid = await verifyAdminPassword(input.currentPassword, user.password_hash);
    if (!currentValid) {
      throw new AdminCommandError('invalid_input', 'Текущий пароль неверен');
    }
    const problem = this.#checkNewPassword(input.newPassword, input.currentPassword);
    if (problem !== null) {
      throw new AdminCommandError('validation_error', 'Новый пароль не подходит', {
        issues: [{ path: ['newPassword'], message: problem }],
      });
    }

    const nextHash = await hashAdminPassword(input.newPassword);
    const updatedAt = this.#now().toISOString();
    this.#db
      .prepare('UPDATE _angarika_admin_users SET password_hash = ? WHERE id = ?')
      .run(nextHash, user.id);

    const removed = Number(
      options.sessionId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(user.id)
            .changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ? AND id <> ?')
            .run(user.id, options.sessionId).changes,
    );
    this.#deleteMfaChallenges(user.id);
    return { sessionsRevoked: removed, updatedAt };
  }

  /** Минимальная длина пароля, объявленная в манифесте панели безопасности. */
  get passwordMinLength(): number {
    return this.#passwordMinLength;
  }

  /** Все пользователи консоли: владелец, редакторы и наблюдатели. */
  listUsers(): readonly AdminUserSummary[] {
    this.#assertOpen();
    const rows = this.#db
      .prepare(
        `SELECT id, username, password_hash, role, totp_secret, totp_enabled_at,
                disabled_at, created_at, created_by
           FROM _angarika_admin_users
          ORDER BY created_at ASC, username ASC`,
      )
      .all() as unknown as readonly UserRow[];
    return rows.map((row) => this.#userSummary(row));
  }

  /** Создаёт пользователя с ролью; пароль сразу хешируется. */
  async createUser(
    input: { readonly username: string; readonly password: string; readonly role: string },
    actorId: string,
  ): Promise<AdminUserSummary> {
    this.#assertOpen();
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
    if (this.#readUserByName(username) !== undefined) {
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
    this.#db
      .prepare(
        `INSERT INTO _angarika_admin_users
          (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(id, username, passwordHash, role, this.#now().toISOString(), actorId);
    return this.#userSummary(this.#requireUser(id));
  }

  /** Меняет роль; последнего владельца разжаловать нельзя. */
  setUserRole(
    input: { readonly id: string; readonly role: string },
    actorId: string,
  ): AdminUserSummary {
    this.#assertOpen();
    const user = this.#requireUser(input.id);
    if (!isAdminRole(input.role)) {
      throw new AdminCommandError('validation_error', 'Неизвестная роль', {
        issues: [{ path: ['role'], message: 'Допустимо: owner, editor, viewer' }],
      });
    }
    if (user.role === 'owner' && input.role !== 'owner' && this.#ownerCount() <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя снять роль с последнего владельца');
    }
    if (user.id === actorId && input.role !== 'owner' && this.#ownerCount() <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя понизить себя: вы последний владелец');
    }
    this.#db
      .prepare('UPDATE _angarika_admin_users SET role = ? WHERE id = ?')
      .run(input.role, user.id);
    return this.#userSummary(this.#requireUser(user.id));
  }

  /** Включает и выключает пользователя; выключение сразу гасит его сессии. */
  setUserDisabled(
    input: { readonly id: string; readonly disabled: boolean },
    actorId: string,
  ): AdminUserSummary {
    this.#assertOpen();
    const user = this.#requireUser(input.id);
    if (user.id === actorId && input.disabled) {
      throw new AdminCommandError('conflict', 'Нельзя отключить себя');
    }
    if (user.role === 'owner' && input.disabled && this.#ownerCount() <= 1) {
      throw new AdminCommandError('conflict', 'Нельзя отключить последнего владельца');
    }
    this.#db
      .prepare('UPDATE _angarika_admin_users SET disabled_at = ? WHERE id = ?')
      .run(input.disabled ? this.#now().toISOString() : null, user.id);
    if (input.disabled) {
      this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(user.id);
    }
    this.#deleteMfaChallenges(user.id);
    return this.#userSummary(this.#requireUser(user.id));
  }

  /** Сбрасывает пароль другого пользователя и завершает его сессии. */
  async resetUserPassword(
    input: { readonly id: string; readonly password: string },
    actorId: string,
  ): Promise<{ readonly revoked: number }> {
    this.#assertOpen();
    const user = this.#requireUser(input.id);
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
    this.#db
      .prepare('UPDATE _angarika_admin_users SET password_hash = ? WHERE id = ?')
      .run(passwordHash, user.id);
    const revoked = Number(
      this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(user.id)
        .changes,
    );
    this.#deleteMfaChallenges(user.id);
    return { revoked };
  }

  #userSummary(row: UserRow): AdminUserSummary {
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

  #ownerCount(): number {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS count FROM _angarika_admin_users WHERE role = 'owner' AND disabled_at IS NULL",
      )
      .get() as { readonly count: number };
    return row.count;
  }

  /** Состояние второго фактора: включён, ожидает подтверждения или выключен. */
  mfaStatus(actorId: string): AdminMfaStatus {
    this.#assertOpen();
    const user = this.#requireUser(actorId);
    const row = this.#db
      .prepare(
        'SELECT COUNT(*) AS count FROM _angarika_admin_recovery_codes WHERE used_at IS NULL AND user_id = ?',
      )
      .get(user.id) as { readonly count: number };
    return {
      enabled: user.totp_enabled_at !== null,
      enabledAt: user.totp_enabled_at,
      recoveryCodesLeft: row.count,
      pending: user.totp_secret !== null && user.totp_enabled_at === null,
    };
  }

  /** Создаёт секрет и возвращает otpauth-ссылку; включение — после confirm. */
  startMfaEnrollment(actorId: string): { readonly secret: string; readonly otpauthUrl: string } {
    this.#assertOpen();
    const user = this.#requireUser(actorId);
    if (user.totp_enabled_at !== null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход уже включён');
    }
    const secret = generateTotpSecret();
    this.#db
      .prepare(
        'UPDATE _angarika_admin_users SET totp_secret = ?, totp_enabled_at = NULL WHERE id = ?',
      )
      .run(this.#protectTotpSecret(secret), user.id);
    return {
      secret,
      otpauthUrl: buildOtpauthUrl({
        secret,
        issuer: this.#appName,
        account: user.username,
      }),
    };
  }

  /** Подтверждает секрет кодом из приложения и выдаёт резервные коды. */
  confirmMfaEnrollment(
    input: { readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): { readonly recoveryCodes: readonly string[]; readonly enabledAt: string } {
    this.#assertOpen();
    const user = this.#requireUser(actorId);
    if (user.totp_secret === null) {
      throw new AdminCommandError('conflict', 'Сначала начните подключение 2FA');
    }
    if (user.totp_enabled_at !== null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход уже включён');
    }
    // Подтверждение подключения не «съедает» шаг: сразу после включения
    // пользователь входит тем же кодом, пока он ещё действует.
    if (!verifyTotp(user.totp_secret, input.code, now.getTime())) {
      throw new AdminCommandError('validation_error', 'Код не подошёл', {
        issues: [{ path: ['code'], message: 'Проверьте код в приложении' }],
      });
    }
    const recoveryCodes = generateRecoveryCodes(10);
    const enabledAt = now.toISOString();
    this.#transaction(() => {
      this.#db
        .prepare(
          'UPDATE _angarika_admin_users SET totp_enabled_at = ?, totp_last_used_step = NULL WHERE id = ?',
        )
        .run(enabledAt, user.id);
      this.#db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(user.id);
      const insert = this.#db.prepare(
        'INSERT INTO _angarika_admin_recovery_codes (code_hash, created_at, used_at, user_id) VALUES (?, ?, NULL, ?)',
      );
      for (const code of recoveryCodes) insert.run(hashRecoveryCode(code), enabledAt, user.id);
      this.#deleteMfaChallenges(user.id);
      this.#revokeOtherSessions(user.id, sessionId);
    });
    return { recoveryCodes, enabledAt };
  }

  /** Выключает 2FA: нужен и пароль, и действующий код (TOTP или резервный). */
  async disableMfa(
    input: { readonly password: string; readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): Promise<{ readonly disabled: true }> {
    this.#assertOpen();
    const user = this.#requireUser(actorId);
    if (user.totp_enabled_at === null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход не включён');
    }
    const passwordValid = await verifyAdminPassword(input.password, user.password_hash);
    if (!passwordValid) {
      throw new AdminCommandError('invalid_input', 'Текущий пароль неверен');
    }
    // Выключение требует и пароль, и код; шаг не «съедаем», чтобы можно было
    // выключить 2FA тем же кодом, которым только что вошли.
    const totpValid =
      user.totp_secret !== null && verifyTotp(user.totp_secret, input.code, now.getTime());
    const recoveryValid =
      !totpValid && this.#consumeRecoveryCode(input.code, now.toISOString(), user.id);
    if (!totpValid && !recoveryValid) {
      throw new AdminCommandError('validation_error', 'Код не подошёл', {
        issues: [{ path: ['code'], message: 'Проверьте код или резервный код' }],
      });
    }
    this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE _angarika_admin_users
              SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_used_step = NULL
            WHERE id = ?`,
        )
        .run(user.id);
      this.#db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(user.id);
      this.#deleteMfaChallenges(user.id);
      this.#revokeOtherSessions(user.id, sessionId);
    });
    return { disabled: true };
  }

  /**
   * Удаляет старые записи аудита: по возрасту и/или оставляя N последних.
   * Без аргументов применяет `auditRetention` из настроек.
   */
  pruneAudit(options: { readonly olderThanDays?: number; readonly maxRows?: number } = {}): number {
    this.#assertOpen();
    const olderThanDays = options.olderThanDays ?? this.#auditRetention?.maxAgeDays;
    const maxRows = options.maxRows ?? this.#auditRetention?.maxRows;
    if (
      olderThanDays !== undefined &&
      (!Number.isSafeInteger(olderThanDays) || olderThanDays < 0)
    ) {
      throw new RangeError('Admin: olderThanDays должен быть целым ≥ 0');
    }
    if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 0)) {
      throw new RangeError('Admin: maxRows должен быть целым ≥ 0');
    }

    let removed = 0;
    if (olderThanDays !== undefined && olderThanDays > 0) {
      const cutoff = new Date(
        this.#now().getTime() - olderThanDays * 24 * 60 * 60 * 1000,
      ).toISOString();
      removed += Number(
        this.#db.prepare('DELETE FROM _angarika_admin_audit WHERE at < ?').run(cutoff).changes,
      );
    }
    if (maxRows !== undefined && maxRows > 0) {
      removed += Number(
        this.#db
          .prepare(
            `DELETE FROM _angarika_admin_audit
              WHERE id < (
                SELECT COALESCE(MIN(id), 0)
                  FROM (SELECT id FROM _angarika_admin_audit ORDER BY id DESC LIMIT ?)
              )`,
          )
          .run(maxRows).changes,
      );
    }
    return removed;
  }

  /** Выгрузка аудита по фильтрам, по возрастанию id; лимит до 5000 записей. */
  exportAudit(
    options: {
      readonly since?: string;
      readonly until?: string;
      readonly commandId?: string;
      readonly result?: 'ok' | 'error';
      readonly actorUsername?: string;
      readonly limit?: number;
    } = {},
  ): readonly AdminAuditEvent[] {
    this.#assertOpen();
    const limit = options.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      throw new RangeError('Admin: limit выгрузки должен быть целым от 1 до 5000');
    }
    const where: string[] = [];
    const values: (string | number)[] = [];
    for (const [name, value] of [
      ['at >= ?', options.since],
      ['at <= ?', options.until],
      ['command_id = ?', options.commandId],
      ['result = ?', options.result],
      ['actor_username = ?', options.actorUsername],
    ] as const) {
      if (value === undefined) continue;
      where.push(name);
      values.push(value);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, actor_username, command_id, request_id, result, error_code, details_json
           FROM _angarika_admin_audit
           ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
           ORDER BY id ASC LIMIT ?`,
      )
      .all(...values, limit) as unknown as readonly AuditRow[];
    return rows.map((row) => mapAuditRow(row));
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

  #readUser(id: string): UserRow | undefined {
    const row = this.#db
      .prepare(
        `SELECT id, username, password_hash, role, totp_secret, totp_enabled_at,
                disabled_at, created_at, created_by
           FROM _angarika_admin_users WHERE id = ?`,
      )
      .get(id) as UserRow | undefined;
    return row === undefined ? undefined : this.#openUser(row);
  }

  #readUserByName(username: string): UserRow | undefined {
    const row = this.#db
      .prepare(
        `SELECT id, username, password_hash, role, totp_secret, totp_enabled_at,
                disabled_at, created_at, created_by
           FROM _angarika_admin_users WHERE username = ?`,
      )
      .get(username) as UserRow | undefined;
    return row === undefined ? undefined : this.#openUser(row);
  }

  /**
   * Секрет TOTP хранится зашифрованным, если задан ключ. Открытый текст из
   * старых баз шифруется лениво при первом чтении; без ключа всё как раньше.
   */
  #openUser(row: UserRow): UserRow {
    const stored = row.totp_secret;
    if (stored === null) return row;
    if (!isEncryptedTotpSecret(stored)) {
      if (this.#totpKey === undefined) return row;
      const result = this.#db
        .prepare(
          'UPDATE _angarika_admin_users SET totp_secret = ? WHERE id = ? AND totp_secret = ?',
        )
        .run(encryptTotpSecret(stored, this.#totpKey), row.id, stored);
      // Между SELECT и UPDATE другой процесс мог выключить/перезаписать MFA:
      // не воскрешаем старый секрет, а перечитываем строку.
      if (result.changes === 0) return this.#readUser(row.id) ?? { ...row, totp_secret: null };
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

  #protectTotpSecret(secret: string): string {
    return this.#totpKey === undefined ? secret : encryptTotpSecret(secret, this.#totpKey);
  }

  #requireUser(actorId: string): UserRow {
    const user = this.#readUser(actorId);
    if (user === undefined) throw new AdminCommandError('not_found', 'Пользователь не найден');
    return user;
  }

  #consumeRecoveryCode(code: string, at: string, userId: string): boolean {
    const hash = hashRecoveryCode(code);
    const row = this.#db
      .prepare(
        `SELECT code_hash FROM _angarika_admin_recovery_codes
          WHERE code_hash = ? AND user_id = ? AND used_at IS NULL`,
      )
      .get(hash, userId) as { readonly code_hash: string } | undefined;
    if (row === undefined) return false;
    this.#db
      .prepare('UPDATE _angarika_admin_recovery_codes SET used_at = ? WHERE code_hash = ?')
      .run(at, hash);
    return true;
  }

  /** Атомарно «занимает» шаг TOTP: повторный код в том же окне не пройдёт. */
  #claimTotpStep(userId: string, step: number): boolean {
    const changed = Number(
      this.#db
        .prepare(
          `UPDATE _angarika_admin_users
              SET totp_last_used_step = ?
            WHERE id = ?
              AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)`,
        )
        .run(step, userId, step).changes,
    );
    return changed === 1;
  }

  #deleteMfaChallenges(actorId: string): number {
    return Number(
      this.#db.prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE actor_id = ?').run(actorId)
        .changes,
    );
  }

  /** Завершает сессии пользователя; текущую можно сохранить. */
  #revokeOtherSessions(actorId: string, sessionId?: string): number {
    const removed = Number(
      sessionId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
            .changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ? AND id <> ?')
            .run(actorId, sessionId).changes,
    );
    return removed;
  }

  #createSession(
    ctx: Context,
    nowMs: number,
    actorId: string,
  ): { readonly session: AdminAuthenticatedSession; readonly headers: readonly ResponseHeader[] } {
    const now = new Date(nowMs);
    const prior = this.#lookupSession(ctx);
    if (prior.kind === 'valid') this.#stmtSessionDelete.run(prior.tokenHash);
    this.#stmtSessionDeleteExpired.run(now.toISOString());

    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const sessionId = randomBytes(16).toString('base64url');
    const expiresAt = new Date(nowMs + this.#sessionTtlMs).toISOString();
    const userAgent = ctx.header('user-agent');
    this.#stmtSessionInsert.run(
      hashToken(token),
      sessionId,
      actorId,
      csrfToken,
      now.toISOString(),
      expiresAt,
      ctx.ip ?? null,
      userAgent === null ? null : userAgent.slice(0, 200),
    );
    return {
      session: {
        authenticated: true,
        actor: this.#actorFor(actorId),
        csrfToken,
        expiresAt,
      },
      headers: [['set-cookie', this.#sessionCookie(token)]],
    };
  }

  #createMfaChallenge(
    nowMs: number,
    actorId: string,
  ): { readonly token: string; readonly expiresAt: string } {
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + MFA_CHALLENGE_TTL_MS).toISOString();
    this.#db
      .prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE expires_at <= ?')
      .run(createdAt);
    this.#db
      .prepare(
        `INSERT INTO _angarika_admin_mfa_challenges
          (token_hash, actor_id, created_at, expires_at, attempts)
         VALUES (?, ?, ?, ?, 0)`,
      )
      .run(hashToken(token), actorId, createdAt, expiresAt);
    return { token, expiresAt };
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }

  #migrateSchema(): void {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS _angarika_admin_sessions (
        id_hash TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS _angarika_admin_sessions_expires
        ON _angarika_admin_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS _angarika_admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_username TEXT,
        command_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        result TEXT NOT NULL CHECK(result IN ('ok', 'error')),
        error_code TEXT,
        details_json TEXT
      );
      CREATE INDEX IF NOT EXISTS _angarika_admin_audit_at
        ON _angarika_admin_audit(at);
      CREATE TABLE IF NOT EXISTS _angarika_admin_credentials (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        password_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );
    `);
    const version = readUserVersion(this.#db);
    if (version < 2) {
      // v2: сессии получают публичный id и подсказку устройства, а хеш пароля
      // переезжает из env в SQLite. Миграция аддитивная: старые сессии остаются.
      this.#transaction(() => {
        ensureColumn(this.#db, '_angarika_admin_sessions', 'id', 'TEXT');
        ensureColumn(this.#db, '_angarika_admin_sessions', 'ip', 'TEXT');
        ensureColumn(this.#db, '_angarika_admin_sessions', 'user_agent', 'TEXT');
        this.#db.exec(
          `UPDATE _angarika_admin_sessions
              SET id = lower(hex(randomblob(16)))
            WHERE id IS NULL`,
        );
        this.#db.exec(
          `CREATE UNIQUE INDEX IF NOT EXISTS _angarika_admin_sessions_id
             ON _angarika_admin_sessions(id)`,
        );
        this.#db.exec('PRAGMA user_version = 2');
      });
    }
    if (version < 3) {
      // v3: второй фактор входа. Секрет TOTP живёт рядом с хешем пароля;
      // резервные коды хранятся только как SHA-256 и гасятся при использовании.
      this.#transaction(() => {
        ensureColumn(this.#db, '_angarika_admin_credentials', 'totp_secret', 'TEXT');
        ensureColumn(this.#db, '_angarika_admin_credentials', 'totp_enabled_at', 'TEXT');
        this.#db.exec(`
          CREATE TABLE IF NOT EXISTS _angarika_admin_mfa_challenges (
            token_hash TEXT PRIMARY KEY,
            actor_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0
          );
          CREATE INDEX IF NOT EXISTS _angarika_admin_mfa_challenges_expires
            ON _angarika_admin_mfa_challenges(expires_at);
          CREATE TABLE IF NOT EXISTS _angarika_admin_recovery_codes (
            code_hash TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            used_at TEXT
          );
          PRAGMA user_version = 3;
        `);
      });
    }
    if (version < 4) {
      // v4: несколько пользователей с ролями. Владелец переносится из
      // единственной строки credentials, пароль и 2FA остаются прежними.
      this.#transaction(() => {
        this.#db.exec(`
          CREATE TABLE IF NOT EXISTS _angarika_admin_users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('owner', 'editor', 'viewer')),
            totp_secret TEXT,
            totp_enabled_at TEXT,
            disabled_at TEXT,
            created_at TEXT NOT NULL,
            created_by TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS _angarika_admin_users_role
            ON _angarika_admin_users(role);
        `);
        ensureColumn(this.#db, '_angarika_admin_recovery_codes', 'user_id', 'TEXT');
        this.#db.exec(
          `UPDATE _angarika_admin_recovery_codes
              SET user_id = '${this.#ownerId.replaceAll("'", "''")}'
            WHERE user_id IS NULL`,
        );
        this.#db
          .prepare(
            `INSERT OR IGNORE INTO _angarika_admin_users
            (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
           SELECT ?, ?, password_hash, 'owner', totp_secret, totp_enabled_at, NULL, updated_at, updated_by
             FROM _angarika_admin_credentials WHERE id = 1`,
          )
          .run(this.#ownerId, this.#ownerUsername);
        this.#db.exec('PRAGMA user_version = 4');
      });
    }
    if (version < 5) {
      // v5: защита от повторного использования TOTP-кода (replay): храним
      // последний успешно принятый шаг времени.
      this.#transaction(() => {
        ensureColumn(this.#db, '_angarika_admin_users', 'totp_last_used_step', 'INTEGER');
        this.#db.exec('PRAGMA user_version = 5');
      });
    }
    if (version < 6) {
      // v6: в аудите храним логин актора: id может остаться у удалённой учётки,
      // журнал должен читаться через год без джойнов.
      this.#transaction(() => {
        ensureColumn(this.#db, '_angarika_admin_audit', 'actor_username', 'TEXT');
        this.#db.exec(`PRAGMA user_version = ${String(ADMIN_SCHEMA_VERSION)}`);
      });
    }
  }

  #bootstrapOwner(passwordHash: string | undefined): void {
    const count = this.#db.prepare('SELECT COUNT(*) AS count FROM _angarika_admin_users').get() as {
      readonly count: number;
    };
    if (count.count > 0) return;
    if (passwordHash === undefined) {
      throw new Error(
        'createAdmin: в базе нет пользователей — передайте passwordHash для первого запуска',
      );
    }
    this.#db
      .prepare(
        `INSERT INTO _angarika_admin_users
          (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
         VALUES (?, ?, ?, 'owner', NULL, NULL, NULL, ?, ?)`,
      )
      .run(this.#ownerId, this.#ownerUsername, passwordHash, this.#startedAt, this.#ownerId);
  }

  /** @internal HTTP-обработчик GET /api/session. */
  handleSession(ctx: Context): Response {
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind === 'valid') {
      const session: AdminAuthenticatedSession = {
        authenticated: true,
        actor: this.#actorFor(lookup.actorId),
        csrfToken: lookup.csrfToken,
        expiresAt: lookup.expiresAt,
      };
      return this.#success(ctx, session);
    }
    const anonymous: AdminSessionView = { authenticated: false };
    return this.#success(
      ctx,
      anonymous,
      lookup.kind === 'invalid' || lookup.kind === 'expired'
        ? [['set-cookie', this.#clearCookie()]]
        : [],
    );
  }

  /** @internal HTTP-обработчик POST /api/session. */
  async handleLogin(ctx: Context): Promise<Response> {
    if (!this.#isAllowedOrigin(ctx)) {
      return this.#error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const nowMs = this.#now().getTime();
    const auditNow = new Date(nowMs);
    const ip = ctx.ip ?? 'unknown';
    const ipKey = `login-ip:${rateIpKey(ip)}`;
    const blockedForMs = this.#rateBlockedFor(ipKey, nowMs);
    if (blockedForMs > 0) {
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      const retryAfter = Math.max(1, Math.ceil(blockedForMs / 1000));
      return this.#error(ctx, 'rate_limited', MESSAGES.rate_limited, {
        headers: [['retry-after', String(retryAfter)]],
      });
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return this.#error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.password !== 'string' ||
      raw.password.length === 0 ||
      raw.password.length > 1024
    ) {
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_input',
      );
      return this.#error(ctx, 'invalid_input', 'Ожидается JSON с полем password');
    }
    const password = raw.password;
    const usernameRaw = raw.username;
    const username =
      typeof usernameRaw === 'string' && usernameRaw.trim() !== ''
        ? usernameRaw.trim().toLowerCase()
        : this.#ownerUsername;
    const pairKey = `login:${rateIpKey(ip)}:${username.slice(0, 64)}`;
    const pairBlockedForMs = this.#rateBlockedFor(pairKey, nowMs);
    if (pairBlockedForMs > 0) {
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      const retryAfter = Math.max(1, Math.ceil(pairBlockedForMs / 1000));
      return this.#error(ctx, 'rate_limited', MESSAGES.rate_limited, {
        headers: [['retry-after', String(retryAfter)]],
      });
    }
    if (!USERNAME_PATTERN.test(username)) {
      this.#recordRateFailure(pairKey, nowMs);
      this.#recordRateFailure(ipKey, nowMs);
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return this.#error(ctx, 'invalid_credentials', MESSAGES.invalid_credentials);
    }
    const user = this.#readUserByName(username);
    const activeUser = user?.disabled_at === null ? user : undefined;
    const passwordHash = activeUser?.password_hash ?? DUMMY_PASSWORD_HASH;
    const passwordMatches = await verifyAdminPassword(password, passwordHash);
    const valid = activeUser !== undefined && passwordMatches;
    if (!valid) {
      this.#recordRateFailure(pairKey, nowMs);
      this.#recordRateFailure(ipKey, nowMs);
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return this.#error(ctx, 'invalid_credentials', MESSAGES.invalid_credentials);
    }
    if (needsAdminPasswordRehash(activeUser.password_hash)) {
      try {
        const upgraded = await hashAdminPassword(password);
        this.#db
          .prepare('UPDATE _angarika_admin_users SET password_hash = ? WHERE id = ?')
          .run(upgraded, activeUser.id);
      } catch {
        // Перехеширование — оптимизация: вход уже подтверждён текущим хешем.
      }
    }
    // Успех сбрасывает только пару «IP + логин»: общий лимит по IP остаётся,
    // иначе вход своим аккаунтом обнулял бы защиту перебора чужого.
    this.#rateEntries.delete(pairKey);
    this.#auditBestEffort(
      auditNow,
      activeUser.id,
      'session.login',
      ctx.requestId,
      'ok',
      undefined,
      {
        username,
        mfa: activeUser.totp_enabled_at !== null,
      },
    );

    if (activeUser.totp_enabled_at !== null) {
      const challenge = this.#createMfaChallenge(nowMs, activeUser.id);
      const view: AdminMfaChallenge = {
        authenticated: false,
        mfaRequired: true,
        challengeToken: challenge.token,
        expiresAt: challenge.expiresAt,
      };
      return this.#success(ctx, view);
    }

    const { session, headers } = this.#createSession(ctx, nowMs, activeUser.id);
    return this.#success(ctx, session, headers);
  }

  /** @internal HTTP-обработчик POST /api/session/mfa: второй шаг входа. */
  async handleMfa(ctx: Context): Promise<Response> {
    if (!this.#isAllowedOrigin(ctx)) {
      return this.#error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const nowMs = this.#now().getTime();
    const auditNow = new Date(nowMs);
    const mfaIp = ctx.ip ?? 'unknown';
    const ipKey = `mfa-ip:${mfaIp}`;
    const blockedForMs = this.#rateBlockedFor(ipKey, nowMs);
    if (blockedForMs > 0) {
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      const retryAfter = Math.max(1, Math.ceil(blockedForMs / 1000));
      return this.#error(ctx, 'rate_limited', MESSAGES.rate_limited, {
        headers: [['retry-after', String(retryAfter)]],
      });
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return this.#error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.challengeToken !== 'string' ||
      !/^[A-Za-z0-9_-]{20,200}$/u.test(raw.challengeToken) ||
      typeof raw.code !== 'string' ||
      raw.code.length === 0 ||
      raw.code.length > 64
    ) {
      return this.#error(ctx, 'invalid_input', 'Ожидается JSON с полями challengeToken и code');
    }

    const tokenHash = hashToken(raw.challengeToken);
    const challenge = this.#db
      .prepare(
        'SELECT token_hash, actor_id, created_at, expires_at, attempts FROM _angarika_admin_mfa_challenges WHERE token_hash = ?',
      )
      .get(tokenHash) as MfaChallengeRow | undefined;
    if (challenge === undefined) {
      this.#auditBestEffort(
        auditNow,
        'anonymous',
        'session.mfa',
        ctx.requestId,
        'error',
        'unauthenticated',
      );
      return this.#error(ctx, 'unauthenticated', 'Код больше не действует — войдите заново');
    }
    if (Date.parse(challenge.expires_at) <= nowMs) {
      this.#auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'session_expired',
      );
      this.#db
        .prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?')
        .run(tokenHash);
      return this.#error(ctx, 'session_expired', 'Время на ввод кода истекло — войдите заново');
    }
    if (challenge.attempts >= MFA_MAX_ATTEMPTS) {
      this.#auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      this.#db
        .prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?')
        .run(tokenHash);
      return this.#error(ctx, 'rate_limited', MESSAGES.rate_limited);
    }

    const challengeUser = this.#readUser(challenge.actor_id);
    if (challengeUser?.disabled_at !== null) {
      this.#auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'unauthenticated',
      );
      this.#db
        .prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?')
        .run(tokenHash);
      return this.#error(ctx, 'unauthenticated', 'Пользователь недоступен');
    }
    const secret = challengeUser.totp_secret;
    const attemptKey = `mfa:${mfaIp}:${challengeUser.id}`;
    const attemptBlockedForMs = this.#rateBlockedFor(attemptKey, nowMs);
    if (attemptBlockedForMs > 0) {
      this.#auditBestEffort(
        auditNow,
        challengeUser.id,
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      const retryAfter = Math.max(1, Math.ceil(attemptBlockedForMs / 1000));
      return this.#error(ctx, 'rate_limited', MESSAGES.rate_limited, {
        headers: [['retry-after', String(retryAfter)]],
      });
    }
    const totpStep = secret === null ? null : findTotpStep(secret, raw.code, nowMs);
    // Шаг «занимается» до выдачи сессии: повторный код в том же окне не пройдёт.
    const totpValid = totpStep !== null && this.#claimTotpStep(challengeUser.id, totpStep);
    const recoveryValid =
      !totpValid &&
      this.#consumeRecoveryCode(raw.code, new Date(nowMs).toISOString(), challengeUser.id);
    if (!totpValid && !recoveryValid) {
      this.#db
        .prepare(
          'UPDATE _angarika_admin_mfa_challenges SET attempts = attempts + 1 WHERE token_hash = ?',
        )
        .run(tokenHash);
      this.#recordRateFailure(attemptKey, nowMs);
      this.#recordRateFailure(ipKey, nowMs);
      this.#auditBestEffort(
        auditNow,
        challengeUser.id,
        'session.mfa',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return this.#error(ctx, 'invalid_credentials', 'Неверный код подтверждения');
    }

    this.#db
      .prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?')
      .run(tokenHash);
    this.#auditBestEffort(
      auditNow,
      challengeUser.id,
      'session.mfa',
      ctx.requestId,
      'ok',
      undefined,
      {
        username: challengeUser.username,
      },
    );
    const { session, headers } = this.#createSession(ctx, nowMs, challengeUser.id);
    return this.#success(ctx, session, headers);
  }

  /** @internal HTTP-обработчик DELETE /api/session. */
  handleLogout(ctx: Context): Response {
    if (!this.#isAllowedOrigin(ctx)) {
      return this.#error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') {
      return this.#unauthorized(ctx, lookup);
    }
    if (!this.#csrfMatches(ctx, lookup.csrfToken)) {
      return this.#error(ctx, 'csrf_failed', MESSAGES.csrf_failed);
    }
    this.#auditBestEffort(this.#now(), lookup.actorId, 'session.logout', ctx.requestId, 'ok');
    this.#stmtSessionDelete.run(lookup.tokenHash);
    const anonymous: AdminSessionView = { authenticated: false };
    return this.#success(ctx, anonymous, [['set-cookie', this.#clearCookie()]]);
  }

  /** @internal HTTP-обработчик GET /api/manifest. */
  handleManifest(ctx: Context): Response {
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);
    return this.#success(ctx, this.#manifestFor(this.#actorFor(lookup.actorId)));
  }

  /** @internal HTTP-обработчик GET /api/system. */
  handleSystem(ctx: Context): Response {
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);
    const actor = this.#actorFor(lookup.actorId);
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
    if (!this.#isAllowedOrigin(ctx)) {
      return this.#error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);

    const commandId = ctx.params.id ?? '';
    const command = this.#commands.get(commandId);
    if (command === undefined) {
      return this.#error(ctx, 'not_found', `Неизвестная команда ${commandId}`);
    }
    const mutates = command.mutates !== false;
    const audited = mutates || command.auditRead === true;
    const actor = this.#actorFor(lookup.actorId);
    const now = this.#now();

    if (!this.#can(actor, command.capability)) {
      if (audited) this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'forbidden');
      return this.#error(ctx, 'forbidden', MESSAGES.forbidden);
    }
    if (mutates && !this.#csrfMatches(ctx, lookup.csrfToken)) {
      this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'csrf_failed');
      return this.#error(ctx, 'csrf_failed', MESSAGES.csrf_failed);
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      if (audited) this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'invalid_input');
      return this.#error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }

    let input: unknown;
    if (command.input !== undefined) {
      let result;
      try {
        result = await command.input['~standard'].validate(raw);
      } catch (error) {
        return this.#internalError(ctx, error, now, actor.id, command, audited);
      }
      if ('issues' in result) {
        const issues = toAdminIssues(result.issues);
        if (audited) {
          this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'validation_error');
        }
        return this.#error(ctx, 'validation_error', MESSAGES.validation_error, { issues });
      }
      input = result.value;
    }

    try {
      const output = await command.run(input, {
        actor,
        requestId: ctx.requestId,
        now,
        sessionId: lookup.sessionId,
      });
      if (audited) {
        let details: AdminAuditDetails | undefined;
        if (command.auditDetails !== undefined) {
          try {
            details = command.auditDetails(output);
          } catch (error) {
            this.#reportError(error, ctx.requestId);
          }
        }
        try {
          this.#audit(now, actor.id, command.id, ctx.requestId, 'ok', undefined, details);
        } catch (error) {
          this.#reportError(error, ctx.requestId);
          return this.#error(ctx, 'internal_error', MESSAGES.internal_error);
        }
      }
      return this.#success(ctx, output);
    } catch (error) {
      if (error instanceof AdminCommandError) {
        if (audited) {
          this.#audit(now, actor.id, command.id, ctx.requestId, 'error', error.code);
        }
        const options: { readonly issues?: readonly AdminIssue[] } =
          error.issues === undefined ? {} : { issues: error.issues };
        return this.#error(ctx, error.code, error.message, options);
      }
      return this.#internalError(ctx, error, now, actor.id, command, audited);
    }
  }

  /** @internal HTTP-обработчик POST /api/resources/:id/list. */
  async handleResourceList(ctx: Context): Promise<Response> {
    if (!this.#isAllowedOrigin(ctx)) {
      return this.#error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = this.#lookupSession(ctx);
    if (lookup.kind !== 'valid') return this.#unauthorized(ctx, lookup);

    const resourceId = ctx.params.id ?? '';
    const resource = this.#resources.get(resourceId);
    if (resource === undefined) {
      return this.#error(ctx, 'not_found', `Неизвестный ресурс ${resourceId}`);
    }
    const actor = this.#actorFor(lookup.actorId);
    if (!this.#can(actor, resource.readCapability)) {
      return this.#error(ctx, 'forbidden', MESSAGES.forbidden);
    }
    const now = this.#now();

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return this.#error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }

    let query: unknown;
    try {
      const result = await resource.list.input['~standard'].validate(raw);
      if ('issues' in result) {
        return this.#error(ctx, 'validation_error', MESSAGES.validation_error, {
          issues: toAdminIssues(result.issues),
        });
      }
      query = result.value;
    } catch (error) {
      this.#reportError(error, ctx.requestId);
      return this.#error(ctx, 'internal_error', MESSAGES.internal_error);
    }

    try {
      const page = await resource.list.run(query, {
        actor,
        requestId: ctx.requestId,
        now,
      });
      return this.#success(ctx, page);
    } catch (error) {
      if (error instanceof AdminCommandError) {
        const options: { readonly issues?: readonly AdminIssue[] } =
          error.issues === undefined ? {} : { issues: error.issues };
        return this.#error(ctx, error.code, error.message, options);
      }
      this.#reportError(error, ctx.requestId);
      return this.#error(ctx, 'internal_error', MESSAGES.internal_error);
    }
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

  #internalError(
    ctx: Context,
    error: unknown,
    now: Date,
    actorId: string,
    command: AdminCommandDefinition<unknown>,
    mutates: boolean,
  ): Response {
    this.#reportError(error, ctx.requestId);
    if (mutates) {
      try {
        this.#audit(now, actorId, command.id, ctx.requestId, 'error', 'internal_error');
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
      lookup.kind === 'none' ? [] : [['set-cookie', this.#clearCookie()]];
    return this.#error(ctx, code, MESSAGES[code], { headers });
  }

  #actorFor(actorId: string): AdminActor {
    const user = this.#readUser(actorId);
    if (user?.disabled_at !== null) {
      return { id: actorId, capabilities: [] };
    }
    return { id: actorId, capabilities: this.#actorCapabilities(user.role) };
  }

  #declaredCapabilities(): readonly string[] {
    const capabilities = new Set<string>();
    for (const panel of this.#panels.values()) {
      if (panel.capability !== undefined) capabilities.add(panel.capability);
    }
    for (const command of this.#commands.values()) {
      if (command.capability !== undefined) capabilities.add(command.capability);
    }
    for (const resource of this.#resources.values()) {
      capabilities.add(resource.readCapability);
    }
    return [...capabilities];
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
    const visiblePanels = [...this.#panels.values()]
      .filter((panel) => this.#can(actor, panel.capability))
      .sort(
        (left, right) => (left.order ?? DEFAULT_PANEL_ORDER) - (right.order ?? DEFAULT_PANEL_ORDER),
      );
    const navigation: AdminNavigationItem[] = visiblePanels.map((panel) => ({
      id: panel.id,
      title: panel.title,
      kind: panel.kind,
      order: panel.order ?? DEFAULT_PANEL_ORDER,
    }));
    const commands = [...this.#commands.values()]
      .filter((command) => this.#can(actor, command.capability))
      .map((command) => describeAdminCommand(command));
    return {
      apiVersion: ADMIN_API_VERSION,
      actor,
      navigation,
      panels: visiblePanels,
      commands,
    };
  }

  #lookupSession(ctx: Context): SessionLookup {
    const token = readCookie(ctx.header('cookie'), ADMIN_SESSION_COOKIE);
    if (token === null) return { kind: 'none' };
    if (!/^[A-Za-z0-9_-]{20,200}$/u.test(token)) return { kind: 'invalid' };
    const tokenHash = hashToken(token);
    const row = this.#stmtSessionGet.get(tokenHash) as SessionRow | undefined;
    if (row === undefined) return { kind: 'invalid' };
    if (typeof row.id !== 'string' || row.id === '') {
      // Строка без публичного id не должна приниматься: отозвать её нельзя.
      this.#stmtSessionDelete.run(tokenHash);
      return { kind: 'invalid' };
    }
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= this.#now().getTime()) {
      this.#stmtSessionDelete.run(tokenHash);
      return { kind: 'expired' };
    }
    const user = this.#readUser(row.actor_id);
    if (user?.disabled_at !== null) {
      // Отключённый пользователь теряет доступ немедленно.
      this.#stmtSessionDelete.run(tokenHash);
      return { kind: 'invalid' };
    }
    return {
      kind: 'valid',
      actorId: row.actor_id,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      tokenHash,
      sessionId: row.id,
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

  #sessionCookie(token: string): string {
    const maxAge = Math.max(1, Math.floor(this.#sessionTtlMs / 1000));
    return `${ADMIN_SESSION_COOKIE}=${token}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  #clearCookie(): string {
    return `${ADMIN_SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  #rateBlockedFor(key: string, nowMs: number): number {
    const entry = this.#rateEntries.get(key);
    if (entry === undefined) {
      return this.#rateOverflowUntil > nowMs ? this.#rateOverflowUntil - nowMs : 0;
    }
    if (entry.resetAt <= nowMs) {
      this.#rateEntries.delete(key);
      return 0;
    }
    return entry.count >= this.#rateMaxAttempts ? entry.resetAt - nowMs : 0;
  }

  #recordRateFailure(key: string, nowMs: number): void {
    if (this.#rateEntries.size >= RATE_SWEEP_THRESHOLD) this.#sweepRateEntries(nowMs);
    const current = this.#rateEntries.get(key);
    if (current === undefined || current.resetAt <= nowMs) {
      // Не вытесняем активные блокировки: флуд новыми ключами не должен
      // снимать уже выставленный лимит. Если все записи заблокированы,
      // новые ключи получают общий fail-closed отказ на окно.
      if (current === undefined && this.#rateEntries.size >= MAX_RATE_ENTRIES) {
        this.#rateOverflowUntil = Math.max(this.#rateOverflowUntil, nowMs + this.#rateWindowMs);
        return;
      }
      this.#rateEntries.set(key, { count: 1, resetAt: nowMs + this.#rateWindowMs });
      return;
    }
    current.count += 1;
  }

  #sweepRateEntries(nowMs: number): void {
    for (const [key, entry] of this.#rateEntries) {
      if (entry.resetAt <= nowMs) this.#rateEntries.delete(key);
    }
    // Вытесняем только незаблокированные записи: активная блокировка не
    // должна сниматься флудом новых ключей.
    while (this.#rateEntries.size >= MAX_RATE_ENTRIES) {
      let evicted = false;
      for (const [key, entry] of this.#rateEntries) {
        if (entry.count < this.#rateMaxAttempts) {
          this.#rateEntries.delete(key);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  #audit(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): void {
    const detailsJson =
      details === undefined ? null : ((JSON.stringify(details) as string | undefined) ?? null);
    this.#stmtAuditInsert.run(
      now.toISOString(),
      actorId,
      this.#auditActorUsername(actorId),
      commandId,
      requestId,
      result,
      errorCode ?? null,
      detailsJson,
    );
    if (this.#auditRetention === undefined) return;
    this.#auditWrites += 1;
    if (this.#auditWrites % AUDIT_PRUNE_EVERY !== 0) return;
    try {
      this.pruneAudit();
    } catch {
      // Сбой фоновой очистки не должен отменять уже записанное событие.
    }
  }

  /** Логин для журнала: id остаётся, даже если учётку потом удалят. */
  #auditActorUsername(actorId: string): string | null {
    if (actorId === '' || actorId === 'anonymous') return null;
    try {
      const row = this.#db
        .prepare('SELECT username FROM _angarika_admin_users WHERE id = ?')
        .get(actorId) as { readonly username?: string } | undefined;
      return row?.username ?? null;
    } catch {
      return null;
    }
  }

  /** Аудит не должен ломать вход: ошибка записи уходит в onError. */
  #auditBestEffort(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): void {
    try {
      this.#audit(now, actorId, commandId, requestId, result, errorCode, details);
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

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function isAdminRole(value: string): value is AdminRole {
  return value === 'owner' || value === 'editor' || value === 'viewer';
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

/** Все id команд, на которые ссылается панель. */
function panelCommandIds(panel: AdminPanelDescriptor): readonly string[] {
  switch (panel.kind) {
    case 'blocks':
      return [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
        ...(panel.mediaCommand === undefined ? [] : [panel.mediaCommand]),
        ...(panel.pagePreviewCommand === undefined ? [] : [panel.pagePreviewCommand]),
      ];
    case 'content':
      return [
        panel.commands.read,
        panel.commands.saveDraft,
        panel.commands.publish,
        panel.commands.rollback,
        panel.commands.history,
        panel.commands.preview,
        ...(panel.pagePreviewCommand === undefined ? [] : [panel.pagePreviewCommand]),
        ...(panel.page === undefined
          ? []
          : [panel.page.publish, panel.page.list, panel.page.rollback]),
      ];
    case 'media':
      return [panel.commands.list, panel.commands.upload, panel.commands.delete];
    case 'security':
      return [
        panel.commands.changePassword,
        panel.commands.sessions,
        panel.commands.revokeSession,
        panel.commands.logoutEverywhere,
        ...(panel.commands.mfaStatus === undefined ? [] : [panel.commands.mfaStatus]),
        ...(panel.commands.mfaStart === undefined ? [] : [panel.commands.mfaStart]),
        ...(panel.commands.mfaConfirm === undefined ? [] : [panel.commands.mfaConfirm]),
        ...(panel.commands.mfaDisable === undefined ? [] : [panel.commands.mfaDisable]),
      ];
    case 'settings':
      return [panel.readCommand, panel.command];
    case 'users':
      return [
        panel.commands.list,
        panel.commands.create,
        panel.commands.setRole,
        panel.commands.setDisabled,
        panel.commands.resetPassword,
      ];
    case 'resource':
      return [
        ...(panel.exportCommand === undefined ? [] : [panel.exportCommand]),
        ...(panel.pruneCommand === undefined ? [] : [panel.pruneCommand]),
      ];
    case 'system':
      return [];
  }
}

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as
    { readonly user_version?: unknown } | undefined;
  const value = row?.user_version;
  return typeof value === 'number' ? value : 0;
}

/** Аддитивная миграция: добавляет колонку, только если её ещё нет. */
function ensureColumn(db: DatabaseSync, table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as readonly {
    readonly name: string;
  }[];
  if (columns.some((entry) => entry.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}

function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return part.slice(index + 1).trim();
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function toAdminIssues(issues: readonly AdminSchemaIssue[]): AdminIssue[] {
  return issues.map((issue) => ({
    path: (issue.path ?? []).flatMap((segment) => {
      if (typeof segment === 'string' || typeof segment === 'number') return [segment];
      if (typeof segment === 'object') {
        const key = segment.key;
        if (typeof key === 'string' || typeof key === 'number') return [key];
      }
      return [];
    }),
    message: issue.message,
  }));
}

function mapAuditRow(row: AuditRow): AdminAuditEvent {
  let details: AdminAuditDetails | undefined;
  if (row.details_json !== null) {
    try {
      const parsed: unknown = JSON.parse(row.details_json);
      if (isPlainRecord(parsed)) details = parsed as AdminAuditDetails;
    } catch {
      // Повреждённые метаданные не должны ломать чтение остального журнала.
    }
  }
  return {
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    ...(row.actor_username === null ? {} : { actorUsername: row.actor_username }),
    commandId: row.command_id,
    requestId: row.request_id,
    result: row.result === 'ok' ? 'ok' : 'error',
    ...(row.error_code !== null && isAdminErrorCode(row.error_code)
      ? { errorCode: row.error_code }
      : {}),
    ...(details === undefined ? {} : { details }),
  };
}

function toHeaders(pairs: readonly (readonly [string, string])[]): [string, string][] {
  return pairs.map(([key, value]) => [key, value]);
}
