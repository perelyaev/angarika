import { createHash, randomBytes } from 'node:crypto';
import type {
  AdminAuditAppendInput,
  AdminAuditExportQuery,
  AdminAuditPort,
  AdminAuditQuery,
  AdminCreatedMfaChallenge,
  AdminCreateSessionInput,
  AdminMfaChallengeRow,
  AdminMfaPort,
  AdminSessionsPort,
  AdminStoragePort,
  AdminUserInsert,
  AdminUserRecord,
  AdminUsersPort,
} from './admin-storage-types.js';
import type { PostgresQueryable } from './storage.js';
import { pgNumber, pgRequiredString, pgString } from './pg-values.js';

export interface PostgresAdminStorageOptions {
  /** Префикс таблиц; по умолчанию `angarika_admin`. */
  readonly prefix?: string;
  readonly secureCookies?: boolean;
  readonly sessionTtlMs?: number;
  readonly mfaChallengeTtlMs?: number;
  readonly now?: () => number;
}

const PREFIX = /^[a-z_][a-z0-9_]{0,40}$/u;
const SESSION_COOKIE = 'angarika_admin';
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MFA_TTL_MS = 5 * 60 * 1000;
const MAX_SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/u;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{20,200}$/u;

/**
 * PostgreSQL-хранилище Admin: users, sessions, audit, MFA-челленджи и
 * резервные коды. Подключается через `AdminOptions.storage`.
 */
export class PostgresAdminStorage implements AdminStoragePort {
  readonly #pool: PostgresQueryable;
  readonly #prefix: string;
  readonly #secureCookies: boolean;
  readonly #sessionTtlMs: number;
  readonly #mfaTtlMs: number;
  readonly #now: () => number;

  readonly users: AdminUsersPort;
  readonly sessions: AdminSessionsPort;
  readonly audit: AdminAuditPort;
  readonly mfa: AdminMfaPort;

  constructor(pool: PostgresQueryable, options: PostgresAdminStorageOptions = {}) {
    const prefix = options.prefix ?? 'angarika_admin';
    if (!PREFIX.test(prefix)) {
      throw new RangeError('PostgresAdminStorage: prefix должен быть lower_snake_case');
    }
    this.#pool = pool;
    this.#prefix = prefix;
    this.#secureCookies = options.secureCookies !== false;
    this.#sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.#mfaTtlMs = options.mfaChallengeTtlMs ?? DEFAULT_MFA_TTL_MS;
    this.#now = options.now ?? Date.now;

    this.users = this.#createUsers();
    this.sessions = this.#createSessions();
    this.audit = this.#createAudit();
    this.mfa = this.#createMfa();
  }

  /** Создаёт таблицы; идемпотентно. */
  async init(): Promise<void> {
    const t = this.#table.bind(this);
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${t('users')} (
        id                 TEXT PRIMARY KEY,
        username           TEXT NOT NULL UNIQUE,
        password_hash      TEXT NOT NULL,
        role               TEXT NOT NULL,
        totp_secret        TEXT,
        totp_enabled_at    TEXT,
        totp_last_used_step BIGINT,
        disabled_at        TEXT,
        created_at         TEXT NOT NULL,
        created_by         TEXT NOT NULL
      )
    `);
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${t('sessions')} (
        id_hash    TEXT PRIMARY KEY,
        id         TEXT NOT NULL,
        actor_id   TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        ip         TEXT,
        user_agent TEXT
      )
    `);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${t('sessions')}_actor ON ${t('sessions')}(actor_id)`,
    );
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${t('audit')} (
        id             BIGSERIAL PRIMARY KEY,
        at             TEXT NOT NULL,
        actor_id       TEXT NOT NULL,
        actor_username TEXT,
        command_id     TEXT NOT NULL,
        request_id     TEXT NOT NULL,
        result         TEXT NOT NULL CHECK (result IN ('ok', 'error')),
        error_code     TEXT,
        details_json   TEXT
      )
    `);
    await this.#pool.query(`CREATE INDEX IF NOT EXISTS ${t('audit')}_at ON ${t('audit')}(at)`);
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${t('mfa_challenges')} (
        token_hash TEXT PRIMARY KEY,
        actor_id   TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts   INTEGER NOT NULL DEFAULT 0
      )
    `);
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${t('recovery_codes')} (
        code_hash  TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        created_at TEXT NOT NULL,
        used_at    TEXT
      )
    `);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${t('recovery_codes')}_user ON ${t('recovery_codes')}(user_id)`,
    );
  }

  async close(): Promise<void> {
    // Соединение принадлежит хосту: закрывать его здесь нельзя.
  }

  #table(name: string): string {
    return `${this.#prefix}_${name}`;
  }

  #cookie(token: string): string {
    const maxAge = Math.max(1, Math.floor(this.#sessionTtlMs / 1000));
    return `${SESSION_COOKIE}=${token}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  #clearCookie(): string {
    return `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  #createUsers(): AdminUsersPort {
    const users = this.#table('users');
    return {
      list: async () => {
        const result = await this.#pool.query(
          `SELECT * FROM ${users} ORDER BY created_at ASC, username ASC`,
        );
        return result.rows.map(rowToUser);
      },
      read: async (id) => {
        const result = await this.#pool.query(`SELECT * FROM ${users} WHERE id = $1`, [id]);
        return result.rows[0] === undefined ? undefined : rowToUser(result.rows[0]);
      },
      readByName: async (username) => {
        const result = await this.#pool.query(`SELECT * FROM ${users} WHERE username = $1`, [
          username,
        ]);
        return result.rows[0] === undefined ? undefined : rowToUser(result.rows[0]);
      },
      insert: async (record: AdminUserInsert) => {
        await this.#pool.query(
          `INSERT INTO ${users}
            (id, username, password_hash, role, totp_secret, totp_enabled_at,
             totp_last_used_step, disabled_at, created_at, created_by)
           VALUES ($1, $2, $3, $4, NULL, NULL, NULL, NULL, $5, $6)`,
          [
            record.id,
            record.username,
            record.passwordHash,
            record.role,
            record.createdAt,
            record.createdBy,
          ],
        );
      },
      updateRole: async (id, role) => {
        await this.#pool.query(`UPDATE ${users} SET role = $1 WHERE id = $2`, [role, id]);
      },
      updateDisabled: async (id, disabledAt) => {
        await this.#pool.query(`UPDATE ${users} SET disabled_at = $1 WHERE id = $2`, [
          disabledAt,
          id,
        ]);
      },
      updatePasswordHash: async (id, passwordHash) => {
        await this.#pool.query(`UPDATE ${users} SET password_hash = $1 WHERE id = $2`, [
          passwordHash,
          id,
        ]);
      },
      replaceTotpSecretIfUnchanged: async (id, stored, next) => {
        const result = await this.#pool.query(
          `UPDATE ${users} SET totp_secret = $1 WHERE id = $2 AND totp_secret = $3 RETURNING id`,
          [next, id, stored],
        );
        return result.rows.length;
      },
      ownerCount: async () => {
        const result = await this.#pool.query(
          `SELECT COUNT(*) AS count FROM ${users}
            WHERE role = 'owner' AND disabled_at IS NULL`,
        );
        return Number(result.rows[0]?.count ?? 0);
      },
      count: async () => {
        const result = await this.#pool.query(`SELECT COUNT(*) AS count FROM ${users}`);
        return Number(result.rows[0]?.count ?? 0);
      },
    };
  }

  #createSessions(): AdminSessionsPort {
    const sessions = this.#table('sessions');
    return {
      lookupFromCookieHeader: async (header) => {
        const token = readCookie(header, SESSION_COOKIE);
        if (token === null) return { kind: 'none' };
        if (!SESSION_TOKEN.test(token)) return { kind: 'invalid' };
        const tokenHash = sha256(token);
        const result = await this.#pool.query(
          `SELECT id_hash, id, actor_id, csrf_token, created_at, expires_at
             FROM ${sessions} WHERE id_hash = $1`,
          [tokenHash],
        );
        const row = result.rows[0];
        if (row === undefined) return { kind: 'invalid' };
        const sessionId = pgRequiredString(row.id);
        if (sessionId === '') {
          await this.#pool.query(`DELETE FROM ${sessions} WHERE id_hash = $1`, [tokenHash]);
          return { kind: 'invalid' };
        }
        const expiresAt = String(row.expires_at);
        const expiresMs = Date.parse(expiresAt);
        if (!Number.isFinite(expiresMs) || expiresMs <= this.#now()) {
          await this.#pool.query(`DELETE FROM ${sessions} WHERE id_hash = $1`, [tokenHash]);
          return { kind: 'expired' };
        }
        return {
          kind: 'valid',
          actorId: String(row.actor_id),
          csrfToken: String(row.csrf_token),
          expiresAt,
          tokenHash,
          sessionId,
        };
      },
      create: async (input: AdminCreateSessionInput) => {
        const now = new Date(input.nowMs);
        if (input.priorTokenHash !== undefined) {
          await this.#pool.query(`DELETE FROM ${sessions} WHERE id_hash = $1`, [
            input.priorTokenHash,
          ]);
        }
        await this.#pool.query(`DELETE FROM ${sessions} WHERE expires_at <= $1`, [
          now.toISOString(),
        ]);
        const token = randomBytes(32).toString('base64url');
        const csrfToken = randomBytes(32).toString('base64url');
        const sessionId = randomBytes(16).toString('base64url');
        const expiresAt = new Date(input.nowMs + this.#sessionTtlMs).toISOString();
        await this.#pool.query(
          `INSERT INTO ${sessions}
            (id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            sha256(token),
            sessionId,
            input.actorId,
            csrfToken,
            now.toISOString(),
            expiresAt,
            input.ip,
            input.userAgent === null ? null : input.userAgent.slice(0, 200),
          ],
        );
        return { csrfToken, expiresAt, cookie: this.#cookie(token) };
      },
      delete: async (tokenHash) => {
        await this.#pool.query(`DELETE FROM ${sessions} WHERE id_hash = $1`, [tokenHash]);
      },
      deleteExpired: async (now) => {
        await this.#pool.query(`DELETE FROM ${sessions} WHERE expires_at <= $1`, [now]);
      },
      list: async (actorId, currentSessionId) => {
        await this.#pool.query(`DELETE FROM ${sessions} WHERE expires_at <= $1`, [
          new Date(this.#now()).toISOString(),
        ]);
        const result = await this.#pool.query(
          `SELECT id, created_at, expires_at, ip, user_agent FROM ${sessions}
            WHERE ($1::text IS NULL OR actor_id = $1)
            ORDER BY created_at DESC`,
          [actorId ?? null],
        );
        return result.rows.map((row) => ({
          id: String(row.id),
          createdAt: String(row.created_at),
          expiresAt: String(row.expires_at),
          current: String(row.id) === currentSessionId,
          ...(pgString(row.ip) === null ? {} : { ip: pgString(row.ip) }),
          ...(pgString(row.user_agent) === null ? {} : { userAgent: pgString(row.user_agent) }),
        }));
      },
      revokeOne: async (sessionId, actorId) => {
        if (!MAX_SESSION_ID.test(sessionId)) {
          throw new RangeError('Некорректный id сессии');
        }
        const result = await this.#pool.query(
          `DELETE FROM ${sessions}
            WHERE id = $1 AND ($2::text IS NULL OR actor_id = $2)
            RETURNING id_hash`,
          [sessionId, actorId ?? null],
        );
        if (result.rows.length === 0) throw new Error('Сессия не найдена или уже завершена');
        return result.rows.length;
      },
      revokeAll: async (actorId) => {
        const result = await this.#pool.query(
          `DELETE FROM ${sessions} WHERE actor_id = $1 RETURNING id_hash`,
          [actorId],
        );
        return result.rows.length;
      },
      revokeOthers: async (actorId, sessionId) => {
        const result = await this.#pool.query(
          `DELETE FROM ${sessions}
            WHERE actor_id = $1 AND ($2::text IS NULL OR id <> $2)
            RETURNING id_hash`,
          [actorId, sessionId ?? null],
        );
        return result.rows.length;
      },
      clearCookie: () => this.#clearCookie(),
    };
  }

  #createAudit(): AdminAuditPort {
    const audit = this.#table('audit');
    return {
      append: async (input: AdminAuditAppendInput) => {
        await this.#pool.query(
          `INSERT INTO ${audit}
            (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            input.at.toISOString(),
            input.actorId,
            null,
            input.commandId,
            input.requestId,
            input.result,
            input.errorCode ?? null,
            input.details === undefined ? null : JSON.stringify(input.details),
          ],
        );
      },
      prune: async (options = {}) => {
        let removed = 0;
        if (options.olderThanDays !== undefined && options.olderThanDays > 0) {
          const cutoff = new Date(
            this.#now() - options.olderThanDays * 24 * 60 * 60 * 1000,
          ).toISOString();
          const result = await this.#pool.query(`DELETE FROM ${audit} WHERE at < $1 RETURNING id`, [
            cutoff,
          ]);
          removed += result.rows.length;
        }
        if (options.maxRows !== undefined && options.maxRows > 0) {
          const result = await this.#pool.query(
            `DELETE FROM ${audit}
              WHERE id < (
                SELECT COALESCE(MIN(id), 0)
                  FROM (SELECT id FROM ${audit} ORDER BY id DESC LIMIT $1) AS keep
              )
              RETURNING id`,
            [options.maxRows],
          );
          removed += result.rows.length;
        }
        return removed;
      },
      list: async (query: AdminAuditQuery = {}) => {
        const limit = clampLimit(query.limit, 50, 200);
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (query.before !== undefined) {
          params.push(query.before);
          where.push(`id < $${String(params.length)}`);
        }
        if (query.result !== undefined) {
          params.push(query.result);
          where.push(`result = $${String(params.length)}`);
        }
        if (query.commandId !== undefined) {
          params.push(query.commandId);
          where.push(`command_id = $${String(params.length)}`);
        }
        if (query.actorUsername !== undefined) {
          params.push(query.actorUsername);
          where.push(`actor_username = $${String(params.length)}`);
        }
        params.push(limit + 1);
        const result = await this.#pool.query(
          `SELECT * FROM ${audit}
            ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
            ORDER BY id DESC LIMIT $${String(params.length)}`,
          params,
        );
        const items = result.rows.slice(0, limit).map(rowToAuditEvent);
        const last = items[items.length - 1];
        return {
          items,
          ...(result.rows.length > limit && last !== undefined ? { nextCursor: last.id } : {}),
        };
      },
      export: async (query: AdminAuditExportQuery = {}) => {
        const limit = clampLimit(query.limit, 5_000, 5_000);
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (query.since !== undefined) {
          params.push(query.since);
          where.push(`at >= $${String(params.length)}`);
        }
        if (query.until !== undefined) {
          params.push(query.until);
          where.push(`at <= $${String(params.length)}`);
        }
        if (query.commandId !== undefined) {
          params.push(query.commandId);
          where.push(`command_id = $${String(params.length)}`);
        }
        if (query.result !== undefined) {
          params.push(query.result);
          where.push(`result = $${String(params.length)}`);
        }
        params.push(limit);
        const result = await this.#pool.query(
          `SELECT * FROM ${audit}
            ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
            ORDER BY id ASC LIMIT $${String(params.length)}`,
          params,
        );
        return result.rows.map(rowToAuditEvent);
      },
    };
  }

  #createMfa(): AdminMfaPort {
    const users = this.#table('users');
    const challenges = this.#table('mfa_challenges');
    const codes = this.#table('recovery_codes');
    return {
      create: async (actorId, nowMs): Promise<AdminCreatedMfaChallenge> => {
        const token = randomBytes(32).toString('base64url');
        const createdAt = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + this.#mfaTtlMs).toISOString();
        await this.#pool.query(`DELETE FROM ${challenges} WHERE expires_at <= $1`, [createdAt]);
        await this.#pool.query(
          `INSERT INTO ${challenges} (token_hash, actor_id, created_at, expires_at, attempts)
           VALUES ($1, $2, $3, $4, 0)`,
          [sha256(token), actorId, createdAt, expiresAt],
        );
        return { token, expiresAt };
      },
      find: async (tokenHash): Promise<AdminMfaChallengeRow | undefined> => {
        const result = await this.#pool.query(
          `SELECT token_hash, actor_id, created_at, expires_at, attempts
             FROM ${challenges} WHERE token_hash = $1`,
          [tokenHash],
        );
        const row = result.rows[0];
        if (row === undefined) return undefined;
        return {
          token_hash: String(row.token_hash),
          actor_id: String(row.actor_id),
          created_at: String(row.created_at),
          expires_at: String(row.expires_at),
          attempts: Number(row.attempts ?? 0),
        };
      },
      incrementAttempts: async (tokenHash) => {
        await this.#pool.query(
          `UPDATE ${challenges} SET attempts = attempts + 1 WHERE token_hash = $1`,
          [tokenHash],
        );
      },
      delete: async (tokenHash) => {
        await this.#pool.query(`DELETE FROM ${challenges} WHERE token_hash = $1`, [tokenHash]);
      },
      deleteForActor: async (actorId) => {
        const result = await this.#pool.query(
          `DELETE FROM ${challenges} WHERE actor_id = $1 RETURNING token_hash`,
          [actorId],
        );
        return result.rows.length;
      },
      setPendingSecret: async (userId, storedSecret) => {
        await this.#pool.query(
          `UPDATE ${users} SET totp_secret = $1, totp_enabled_at = NULL WHERE id = $2`,
          [storedSecret, userId],
        );
      },
      enable: async (userId, enabledAt) => {
        await this.#pool.query(
          `UPDATE ${users} SET totp_enabled_at = $1, totp_last_used_step = NULL WHERE id = $2`,
          [enabledAt, userId],
        );
      },
      disable: async (userId) => {
        await this.#pool.query(
          `UPDATE ${users}
              SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_used_step = NULL
            WHERE id = $1`,
          [userId],
        );
      },
      claimTotpStep: async (userId, step) => {
        const result = await this.#pool.query(
          `UPDATE ${users} SET totp_last_used_step = $1
            WHERE id = $2 AND (totp_last_used_step IS NULL OR totp_last_used_step < $1)
            RETURNING id`,
          [step, userId],
        );
        return result.rows.length === 1;
      },
      countRecoveryCodes: async (userId) => {
        const result = await this.#pool.query(
          `SELECT COUNT(*) AS count FROM ${codes} WHERE used_at IS NULL AND user_id = $1`,
          [userId],
        );
        return Number(result.rows[0]?.count ?? 0);
      },
      replaceRecoveryCodes: async (userId, list, createdAt) => {
        await this.#pool.query(`DELETE FROM ${codes} WHERE user_id = $1`, [userId]);
        for (const code of list) {
          await this.#pool.query(
            `INSERT INTO ${codes} (code_hash, created_at, used_at, user_id)
             VALUES ($1, $2, NULL, $3)`,
            [hashRecoveryCode(code), createdAt, userId],
          );
        }
      },
      clearRecoveryCodes: async (userId) => {
        await this.#pool.query(`DELETE FROM ${codes} WHERE user_id = $1`, [userId]);
      },
      consumeRecoveryCode: async (code, at, userId) => {
        const result = await this.#pool.query(
          `UPDATE ${codes} SET used_at = $1
            WHERE code_hash = $2 AND user_id = $3 AND used_at IS NULL
            RETURNING code_hash`,
          [at, hashRecoveryCode(code), userId],
        );
        return result.rows.length === 1;
      },
    };
  }
}

/** Готовое хранилище: создаёт таблицы и возвращает порт. */
export async function createPostgresAdminStorage(
  pool: PostgresQueryable,
  options: PostgresAdminStorageOptions = {},
): Promise<PostgresAdminStorage> {
  const storage = new PostgresAdminStorage(pool, options);
  await storage.init();
  return storage;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Повторяет `hashRecoveryCode` из admin: нормализация + SHA-256. */
function hashRecoveryCode(code: string): string {
  return sha256(code.replace(/[^a-z0-9]/giu, '').toUpperCase());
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

function rowToUser(row: Record<string, unknown>): AdminUserRecord {
  return {
    id: pgRequiredString(row.id),
    username: pgRequiredString(row.username),
    password_hash: pgRequiredString(row.password_hash),
    role: pgRequiredString(row.role),
    totp_secret: pgString(row.totp_secret),
    totp_enabled_at: pgString(row.totp_enabled_at),
    disabled_at: pgString(row.disabled_at),
    created_at: pgRequiredString(row.created_at),
    created_by: pgRequiredString(row.created_by),
  };
}

function rowToAuditEvent(row: Record<string, unknown>): {
  readonly id: number;
  readonly at: string;
  readonly actorId: string;
  readonly actorUsername?: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly details?: unknown;
} {
  const actorUsername = pgString(row.actor_username);
  const errorCode = pgString(row.error_code);
  const detailsJson = pgString(row.details_json);
  return {
    id: pgNumber(row.id),
    at: pgRequiredString(row.at),
    actorId: pgRequiredString(row.actor_id),
    ...(actorUsername === null ? {} : { actorUsername }),
    commandId: pgRequiredString(row.command_id),
    requestId: pgRequiredString(row.request_id),
    result: row.result === 'error' ? 'error' : 'ok',
    ...(errorCode === null ? {} : { errorCode }),
    ...(detailsJson === null ? {} : { details: JSON.parse(detailsJson) as unknown }),
  };
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}
