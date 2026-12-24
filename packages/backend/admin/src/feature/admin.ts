import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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
  type AdminManifest,
  type AdminNavigationItem,
  type AdminPanelDescriptor,
  type AdminResourceDefinition,
  type AdminResourcePanelDescriptor,
  type AdminSchemaIssue,
  type AdminSessionSummary,
  type AdminSessionView,
  type AdminSystemInfo,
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
import { hashAdminPassword, isAdminPasswordHash, verifyAdminPassword } from './password.js';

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

const DEFAULT_OWNER_ID = 'owner';
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_RATE_MAX_ATTEMPTS = 10;
const DEFAULT_RATE_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const DEFAULT_PANEL_ORDER = 100;
const DEFAULT_PASSWORD_MIN_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 1024;
/** Как часто проверять пределы журнала при записи, не на каждом событии. */
const AUDIT_PRUNE_EVERY = 50;
const ADMIN_SCHEMA_VERSION = 2;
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
  #passwordHash: string;
  readonly #allowedOrigins: ReadonlySet<string>;
  readonly #secureCookies: boolean;
  readonly #sessionTtlMs: number;
  readonly #passwordMinLength: number;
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
    this.#allowedOrigins = allowedOrigins;
    this.#secureCookies = options.secureCookies !== false;
    this.#sessionTtlMs = sessionTtlMs;
    this.#passwordMinLength = passwordMinLength;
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
      this.#passwordHash = this.#bootstrapCredentials(options.passwordHash);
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
        (at, actor_id, command_id, request_id, result, error_code, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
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
    if (this.#commands.has(definition.id)) {
      throw new TypeError(`Admin: команда ${definition.id} уже зарегистрирована`);
    }
    this.#commands.set(definition.id, definition);
    return this;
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
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, command_id, request_id, result, error_code, details_json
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

  /** Активные сессии владельца, новые первыми; `current` — сессия запроса. */
  listSessions(currentSessionId?: string): readonly AdminSessionSummary[] {
    this.#assertOpen();
    this.#stmtSessionDeleteExpired.run(this.#now().toISOString());
    const rows = this.#db
      .prepare(
        `SELECT id, created_at, expires_at, ip, user_agent
           FROM _angarika_admin_sessions
          WHERE id IS NOT NULL
          ORDER BY created_at DESC`,
      )
      .all() as unknown as readonly SessionSummaryRow[];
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

  /** Отзывает одну сессию по публичному id, не раскрывая cookie-токен. */
  revokeSession(sessionId: string): { readonly removed: number } {
    this.#assertOpen();
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/u.test(sessionId)) {
      throw new AdminCommandError('invalid_input', 'Некорректный id сессии');
    }
    const removed = Number(
      this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE id = ?').run(sessionId).changes,
    );
    if (removed === 0) {
      throw new AdminCommandError('not_found', 'Сессия не найдена или уже завершена');
    }
    return { removed };
  }

  /** Завершает все сессии, включая текущую: после ответа cookie недействительна. */
  revokeAllSessions(): { readonly removed: number } {
    this.#assertOpen();
    return {
      removed: Number(this.#db.prepare('DELETE FROM _angarika_admin_sessions').run().changes),
    };
  }

  /**
   * Меняет пароль владельца: проверяет текущий, применяет политику и
   * отзывает остальные сессии. Хеш хранится в SQLite, а не только в env.
   */
  async changePassword(
    input: { readonly currentPassword: string; readonly newPassword: string },
    options: { readonly sessionId?: string | undefined } = {},
  ): Promise<{ readonly sessionsRevoked: number; readonly updatedAt: string }> {
    this.#assertOpen();
    const currentValid = await verifyAdminPassword(input.currentPassword, this.#passwordHash);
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
      .prepare(
        `INSERT INTO _angarika_admin_credentials (id, password_hash, updated_at, updated_by)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           password_hash = excluded.password_hash,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .run(nextHash, updatedAt, this.#ownerId);
    this.#passwordHash = nextHash;

    const removed = Number(
      options.sessionId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions').run().changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE id <> ?')
            .run(options.sessionId).changes,
    );
    return { sessionsRevoked: removed, updatedAt };
  }

  /** Минимальная длина пароля, объявленная в манифесте панели безопасности. */
  get passwordMinLength(): number {
    return this.#passwordMinLength;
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
    ] as const) {
      if (value === undefined) continue;
      where.push(name);
      values.push(value);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, command_id, request_id, result, error_code, details_json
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
    if (readUserVersion(this.#db) >= ADMIN_SCHEMA_VERSION) return;
    // v2: сессии получают публичный id и подсказку устройства, а хеш пароля
    // переезжает из env в SQLite. Миграция аддитивная: старые сессии остаются.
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
    this.#db.exec(`PRAGMA user_version = ${String(ADMIN_SCHEMA_VERSION)}`);
  }

  #bootstrapCredentials(passwordHash: string | undefined): string {
    const row = this.#db
      .prepare('SELECT password_hash FROM _angarika_admin_credentials WHERE id = 1')
      .get() as { readonly password_hash: string } | undefined;
    if (row !== undefined) return row.password_hash;
    if (passwordHash === undefined) {
      throw new Error(
        'createAdmin: в базе нет учётных данных — передайте passwordHash для первого запуска',
      );
    }
    this.#db
      .prepare(
        `INSERT INTO _angarika_admin_credentials (id, password_hash, updated_at, updated_by)
         VALUES (1, ?, ?, ?)`,
      )
      .run(passwordHash, this.#startedAt, this.#ownerId);
    return passwordHash;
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
    const rateKey = ctx.ip ?? 'unknown';
    const blockedForMs = this.#rateBlockedFor(rateKey, nowMs);
    if (blockedForMs > 0) {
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
      return this.#error(ctx, 'invalid_input', 'Ожидается JSON с полем password');
    }
    const password = raw.password;
    const valid = await verifyAdminPassword(password, this.#passwordHash);
    if (!valid) {
      this.#recordRateFailure(rateKey, nowMs);
      return this.#error(ctx, 'invalid_credentials', MESSAGES.invalid_credentials);
    }
    this.#rateEntries.delete(rateKey);

    const now = new Date(nowMs);
    const prior = this.#lookupSession(ctx);
    if (prior.kind === 'valid') this.#stmtSessionDelete.run(prior.tokenHash);
    this.#stmtSessionDeleteExpired.run(now.toISOString());

    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const sessionId = randomBytes(16).toString('base64url');
    const expiresAt = new Date(nowMs + this.#sessionTtlMs).toISOString();
    const userAgent = ctx.header('user-agent');
    this.#stmtSessionInsert.run(
      tokenHash,
      sessionId,
      this.#ownerId,
      csrfToken,
      now.toISOString(),
      expiresAt,
      ctx.ip ?? null,
      userAgent === null ? null : userAgent.slice(0, 200),
    );
    const session: AdminAuthenticatedSession = {
      authenticated: true,
      actor: this.#actorFor(this.#ownerId),
      csrfToken,
      expiresAt,
    };
    return this.#success(ctx, session, [['set-cookie', this.#sessionCookie(token)]]);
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
    const actor = this.#actorFor(lookup.actorId);
    const now = this.#now();

    if (!this.#can(actor, command.capability)) {
      if (mutates) this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'forbidden');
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
      if (mutates) this.#audit(now, actor.id, command.id, ctx.requestId, 'error', 'invalid_input');
      return this.#error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }

    let input: unknown;
    if (command.input !== undefined) {
      let result;
      try {
        result = await command.input['~standard'].validate(raw);
      } catch (error) {
        return this.#internalError(ctx, error, now, actor.id, command, mutates);
      }
      if ('issues' in result) {
        const issues = toAdminIssues(result.issues);
        if (mutates) {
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
      if (mutates) {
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
        if (mutates) {
          this.#audit(now, actor.id, command.id, ctx.requestId, 'error', error.code);
        }
        const options: { readonly issues?: readonly AdminIssue[] } =
          error.issues === undefined ? {} : { issues: error.issues };
        return this.#error(ctx, error.code, error.message, options);
      }
      return this.#internalError(ctx, error, now, actor.id, command, mutates);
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
    return { id: actorId, capabilities: this.#actorCapabilities() };
  }

  #actorCapabilities(): readonly string[] {
    if (this.#fixedCapabilities !== undefined) return [...this.#fixedCapabilities];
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
    if (entry === undefined) return 0;
    if (entry.resetAt <= nowMs) {
      this.#rateEntries.delete(key);
      return 0;
    }
    return entry.count >= this.#rateMaxAttempts ? entry.resetAt - nowMs : 0;
  }

  #recordRateFailure(key: string, nowMs: number): void {
    const current = this.#rateEntries.get(key);
    if (current === undefined || current.resetAt <= nowMs) {
      this.#rateEntries.set(key, { count: 1, resetAt: nowMs + this.#rateWindowMs });
      return;
    }
    current.count += 1;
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
