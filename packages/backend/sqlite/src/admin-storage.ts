import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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

/** Версия схемы Admin в SQLite; растёт только аддитивными миграциями. */
export const ADMIN_SCHEMA_VERSION = 6;

/** Должно совпадать с ADMIN_SESSION_COOKIE из @angarika/admin. */
const SESSION_COOKIE = 'angarika_admin_session';
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MFA_TTL_MS = 5 * 60 * 1000;
const MAX_SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/u;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{20,200}$/u;
const AUDIT_PRUNE_EVERY = 50;

/**
 * Ошибка хранилища с кодом Admin API: admin не импортирует свои ошибки в
 * адаптер, поэтому код передаётся строкой и пробрасывается как есть.
 */
export class AdminStorageError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AdminStorageError';
    this.code = code;
  }
}

export interface SqliteAdminStorageOptions {
  /** Файл SQLite; по умолчанию `:memory:`. */
  readonly databasePath?: string;
  readonly busyTimeoutMs?: number;
  /** Идентификатор владельца для миграции v4 (перенос из credentials). */
  readonly ownerId?: string;
  readonly ownerUsername?: string;
  readonly secureCookies?: boolean;
  readonly sessionTtlMs?: number;
  readonly mfaChallengeTtlMs?: number;
  readonly auditRetention?: { readonly maxAgeDays?: number; readonly maxRows?: number };
  readonly now?: () => number;
}

/**
 * SQLite-хранилище Admin: схема, миграции `user_version`, сессии, аудит,
 * пользователи, MFA-челленджи и резервные коды.
 *
 * Раньше это жило внутри `@angarika/admin`; теперь admin не импортирует
 * `node:sqlite` и подключает хранилище через `AdminOptions.storage`.
 */
export class SqliteAdminStorage implements AdminStoragePort {
  readonly #db: DatabaseSync;
  readonly #secureCookies: boolean;
  readonly #sessionTtlMs: number;
  readonly #mfaTtlMs: number;
  readonly #now: () => number;
  readonly #retention: { readonly maxAgeDays?: number; readonly maxRows?: number } | undefined;
  #auditWrites = 0;

  readonly users: AdminUsersPort;
  readonly sessions: AdminSessionsPort;
  readonly audit: AdminAuditPort;
  readonly mfa: AdminMfaPort;

  constructor(options: SqliteAdminStorageOptions = {}) {
    this.#db = openAdminDatabase({
      databasePath: options.databasePath ?? ':memory:',
      busyTimeoutMs: options.busyTimeoutMs ?? 5_000,
      ownerId: options.ownerId ?? 'owner',
      ownerUsername: options.ownerUsername ?? 'owner',
    });
    this.#secureCookies = options.secureCookies !== false;
    this.#sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.#mfaTtlMs = options.mfaChallengeTtlMs ?? DEFAULT_MFA_TTL_MS;
    this.#now = options.now ?? Date.now;
    this.#retention = options.auditRetention;

    this.users = this.#createUsers();
    this.sessions = this.#createSessions();
    this.audit = this.#createAudit();
    this.mfa = this.#createMfa();
  }

  /** Закрывает соединение; вызывается из `Admin.close()`. */
  close(): Promise<void> {
    this.#db.close();
    return Promise.resolve();
  }

  /** Прямой доступ к соединению для миграций и диагностики хоста. */
  get database(): DatabaseSync {
    return this.#db;
  }

  #cookie(token: string): string {
    const maxAge = Math.max(1, Math.floor(this.#sessionTtlMs / 1000));
    return `${SESSION_COOKIE}=${token}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  #createUsers(): AdminUsersPort {
    const db = this.#db;
    return {
      list: () =>
        db
          .prepare('SELECT * FROM _angarika_admin_users ORDER BY created_at ASC, username ASC')
          .all() as unknown as readonly AdminUserRecord[],
      read: (id) =>
        db.prepare('SELECT * FROM _angarika_admin_users WHERE id = ?').get(id) as
          AdminUserRecord | undefined,
      readByName: (username) =>
        db.prepare('SELECT * FROM _angarika_admin_users WHERE username = ?').get(username) as
          AdminUserRecord | undefined,
      insert: (record: AdminUserInsert) => {
        db.prepare(
          `INSERT INTO _angarika_admin_users
            (id, username, password_hash, role, totp_secret, totp_enabled_at,
             totp_last_used_step, disabled_at, created_at, created_by)
           VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
        ).run(
          record.id,
          record.username,
          record.passwordHash,
          record.role,
          record.createdAt,
          record.createdBy,
        );
      },
      updateRole: (id, role) => {
        db.prepare('UPDATE _angarika_admin_users SET role = ? WHERE id = ?').run(role, id);
      },
      updateDisabled: (id, disabledAt) => {
        db.prepare('UPDATE _angarika_admin_users SET disabled_at = ? WHERE id = ?').run(
          disabledAt,
          id,
        );
      },
      updatePasswordHash: (id, passwordHash) => {
        db.prepare('UPDATE _angarika_admin_users SET password_hash = ? WHERE id = ?').run(
          passwordHash,
          id,
        );
      },
      replaceTotpSecretIfUnchanged: (id, stored, next) =>
        Number(
          db
            .prepare(
              'UPDATE _angarika_admin_users SET totp_secret = ? WHERE id = ? AND totp_secret = ?',
            )
            .run(next, id, stored).changes,
        ),
      ownerCount: () =>
        (
          db
            .prepare(
              `SELECT COUNT(*) AS count FROM _angarika_admin_users
                WHERE role = 'owner' AND disabled_at IS NULL`,
            )
            .get() as { readonly count: number }
        ).count,
      count: () =>
        (
          db.prepare('SELECT COUNT(*) AS count FROM _angarika_admin_users').get() as {
            readonly count: number;
          }
        ).count,
    };
  }

  #createSessions(): AdminSessionsPort {
    const db = this.#db;
    const deleteExpired = (now: string): void => {
      db.prepare('DELETE FROM _angarika_admin_sessions WHERE expires_at <= ?').run(now);
    };
    return {
      lookupFromCookieHeader: (header) => {
        const token = readCookie(header, SESSION_COOKIE);
        if (token === null) return { kind: 'none' };
        if (!SESSION_TOKEN.test(token)) return { kind: 'invalid' };
        const tokenHash = sha256(token);
        const row = db
          .prepare(
            `SELECT id_hash, id, actor_id, csrf_token, created_at, expires_at
               FROM _angarika_admin_sessions WHERE id_hash = ?`,
          )
          .get(tokenHash) as
          | {
              readonly id: string | null;
              readonly actor_id: string;
              readonly csrf_token: string;
              readonly expires_at: string;
            }
          | undefined;
        if (row === undefined) return { kind: 'invalid' };
        if (typeof row.id !== 'string' || row.id === '') {
          // Строка без публичного id не должна приниматься: отозвать её нельзя.
          db.prepare('DELETE FROM _angarika_admin_sessions WHERE id_hash = ?').run(tokenHash);
          return { kind: 'invalid' };
        }
        const expiresMs = Date.parse(row.expires_at);
        if (!Number.isFinite(expiresMs) || expiresMs <= this.#now()) {
          db.prepare('DELETE FROM _angarika_admin_sessions WHERE id_hash = ?').run(tokenHash);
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
      },
      create: (input: AdminCreateSessionInput) => {
        const now = new Date(input.nowMs);
        if (input.priorTokenHash !== undefined) {
          db.prepare('DELETE FROM _angarika_admin_sessions WHERE id_hash = ?').run(
            input.priorTokenHash,
          );
        }
        deleteExpired(now.toISOString());
        const token = randomBytes(32).toString('base64url');
        const csrfToken = randomBytes(32).toString('base64url');
        const sessionId = randomBytes(16).toString('base64url');
        const expiresAt = new Date(input.nowMs + this.#sessionTtlMs).toISOString();
        db.prepare(
          `INSERT INTO _angarika_admin_sessions
            (id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          sha256(token),
          sessionId,
          input.actorId,
          csrfToken,
          now.toISOString(),
          expiresAt,
          input.ip,
          input.userAgent === null ? null : input.userAgent.slice(0, 200),
        );
        return { csrfToken, expiresAt, cookie: this.#cookie(token) };
      },
      delete: (tokenHash) => {
        db.prepare('DELETE FROM _angarika_admin_sessions WHERE id_hash = ?').run(tokenHash);
      },
      deleteExpired: (now) => {
        deleteExpired(now);
      },
      list: (actorId, currentSessionId) => {
        deleteExpired(new Date(this.#now()).toISOString());
        const rows = db
          .prepare(
            `SELECT id, created_at, expires_at, ip, user_agent
               FROM _angarika_admin_sessions
              WHERE id IS NOT NULL AND (? IS NULL OR actor_id = ?)
              ORDER BY created_at DESC`,
          )
          .all(actorId ?? null, actorId ?? null) as unknown as readonly {
          readonly id: string | null;
          readonly created_at: string;
          readonly expires_at: string;
          readonly ip: string | null;
          readonly user_agent: string | null;
        }[];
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
      },
      revokeOne: (sessionId, actorId) => {
        if (!MAX_SESSION_ID.test(sessionId)) {
          throw new AdminStorageError('invalid_input', 'Некорректный id сессии');
        }
        const removed = Number(
          actorId === undefined
            ? db.prepare('DELETE FROM _angarika_admin_sessions WHERE id = ?').run(sessionId).changes
            : db
                .prepare('DELETE FROM _angarika_admin_sessions WHERE id = ? AND actor_id = ?')
                .run(sessionId, actorId).changes,
        );
        if (removed === 0) {
          throw new AdminStorageError('not_found', 'Сессия не найдена или уже завершена');
        }
        return removed;
      },
      revokeAll: (actorId) =>
        Number(
          db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
            .changes,
        ),
      revokeOthers: (actorId, sessionId) =>
        Number(
          sessionId === undefined
            ? db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
                .changes
            : db
                .prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ? AND id <> ?')
                .run(actorId, sessionId).changes,
        ),
      clearCookie: () =>
        `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${
          this.#secureCookies ? '; Secure' : ''
        }`,
    };
  }

  #createAudit(): AdminAuditPort {
    const db = this.#db;
    return {
      append: (input: AdminAuditAppendInput) => {
        const detailsJson = input.details === undefined ? null : JSON.stringify(input.details);
        db.prepare(
          `INSERT INTO _angarika_admin_audit
            (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.at.toISOString(),
          input.actorId,
          this.#actorUsername(input.actorId),
          input.commandId,
          input.requestId,
          input.result,
          input.errorCode ?? null,
          detailsJson,
        );
        if (this.#retention === undefined) return;
        this.#auditWrites += 1;
        if (this.#auditWrites % AUDIT_PRUNE_EVERY !== 0) return;
        try {
          this.#pruneAudit();
        } catch {
          // Сбой фоновой очистки не должен отменять уже записанное событие.
        }
      },
      prune: (options = {}) => this.#pruneAudit(options),
      list: (query: AdminAuditQuery = {}) => {
        const limit = clampLimit(query.limit, 50, 200);
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (query.before !== undefined) {
          where.push('id < ?');
          params.push(query.before);
        }
        if (query.result !== undefined) {
          where.push('result = ?');
          params.push(query.result);
        }
        if (query.commandId !== undefined) {
          where.push('command_id = ?');
          params.push(query.commandId);
        }
        if (query.actorUsername !== undefined) {
          where.push('actor_username = ?');
          params.push(query.actorUsername);
        }
        const rows = db
          .prepare(
            `SELECT * FROM _angarika_admin_audit
              ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
              ORDER BY id DESC LIMIT ?`,
          )
          .all(...params, limit + 1) as unknown as readonly AuditRow[];
        const items = rows.slice(0, limit).map(rowToAuditEvent);
        const last = items[items.length - 1];
        return {
          items,
          ...(rows.length > limit && last !== undefined ? { nextCursor: last.id } : {}),
        };
      },
      export: (query: AdminAuditExportQuery = {}) => {
        const limit = clampLimit(query.limit, 5_000, 5_000);
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (query.since !== undefined) {
          where.push('at >= ?');
          params.push(query.since);
        }
        if (query.until !== undefined) {
          where.push('at <= ?');
          params.push(query.until);
        }
        if (query.commandId !== undefined) {
          where.push('command_id = ?');
          params.push(query.commandId);
        }
        if (query.result !== undefined) {
          where.push('result = ?');
          params.push(query.result);
        }
        const rows = db
          .prepare(
            `SELECT * FROM _angarika_admin_audit
              ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
              ORDER BY id ASC LIMIT ?`,
          )
          .all(...params, limit) as unknown as readonly AuditRow[];
        return rows.map(rowToAuditEvent);
      },
    };
  }

  #pruneAudit(
    options: { readonly olderThanDays?: number; readonly maxRows?: number } = {},
  ): number {
    const db = this.#db;
    const olderThanDays = options.olderThanDays ?? this.#retention?.maxAgeDays;
    const maxRows = options.maxRows ?? this.#retention?.maxRows;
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
      const cutoff = new Date(this.#now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();
      removed += Number(
        db.prepare('DELETE FROM _angarika_admin_audit WHERE at < ?').run(cutoff).changes,
      );
    }
    if (maxRows !== undefined && maxRows > 0) {
      removed += Number(
        db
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

  #actorUsername(actorId: string): string | null {
    const row = this.#db
      .prepare('SELECT username FROM _angarika_admin_users WHERE id = ?')
      .get(actorId) as { readonly username: string } | undefined;
    return row?.username ?? null;
  }

  #createMfa(): AdminMfaPort {
    const db = this.#db;
    return {
      create: (actorId, nowMs): AdminCreatedMfaChallenge => {
        const token = randomBytes(32).toString('base64url');
        const createdAt = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + this.#mfaTtlMs).toISOString();
        db.prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE expires_at <= ?').run(
          createdAt,
        );
        db.prepare(
          `INSERT INTO _angarika_admin_mfa_challenges
            (token_hash, actor_id, created_at, expires_at, attempts)
           VALUES (?, ?, ?, ?, 0)`,
        ).run(sha256(token), actorId, createdAt, expiresAt);
        return { token, expiresAt };
      },
      find: (tokenHash) =>
        db
          .prepare(
            `SELECT token_hash, actor_id, created_at, expires_at, attempts
               FROM _angarika_admin_mfa_challenges WHERE token_hash = ?`,
          )
          .get(tokenHash) as AdminMfaChallengeRow | undefined,
      incrementAttempts: (tokenHash) => {
        db.prepare(
          'UPDATE _angarika_admin_mfa_challenges SET attempts = attempts + 1 WHERE token_hash = ?',
        ).run(tokenHash);
      },
      delete: (tokenHash) => {
        db.prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?').run(
          tokenHash,
        );
      },
      deleteForActor: (actorId) =>
        Number(
          db.prepare('DELETE FROM _angarika_admin_mfa_challenges WHERE actor_id = ?').run(actorId)
            .changes,
        ),
      setPendingSecret: (userId, storedSecret) => {
        db.prepare(
          'UPDATE _angarika_admin_users SET totp_secret = ?, totp_enabled_at = NULL WHERE id = ?',
        ).run(storedSecret, userId);
      },
      enable: (userId, enabledAt) => {
        db.prepare(
          'UPDATE _angarika_admin_users SET totp_enabled_at = ?, totp_last_used_step = NULL WHERE id = ?',
        ).run(enabledAt, userId);
      },
      disable: (userId) => {
        db.prepare(
          `UPDATE _angarika_admin_users
              SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_used_step = NULL
            WHERE id = ?`,
        ).run(userId);
      },
      claimTotpStep: (userId, step) =>
        Number(
          db
            .prepare(
              `UPDATE _angarika_admin_users
                  SET totp_last_used_step = ?
                WHERE id = ?
                  AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)`,
            )
            .run(step, userId, step).changes,
        ) === 1,
      countRecoveryCodes: (userId) =>
        (
          db
            .prepare(
              'SELECT COUNT(*) AS count FROM _angarika_admin_recovery_codes WHERE used_at IS NULL AND user_id = ?',
            )
            .get(userId) as { readonly count: number }
        ).count,
      replaceRecoveryCodes: (userId, codes, createdAt) => {
        db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(userId);
        const insert = db.prepare(
          'INSERT INTO _angarika_admin_recovery_codes (code_hash, created_at, used_at, user_id) VALUES (?, ?, NULL, ?)',
        );
        for (const code of codes) insert.run(hashRecoveryCode(code), createdAt, userId);
      },
      clearRecoveryCodes: (userId) => {
        db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(userId);
      },
      consumeRecoveryCode: (code, at, userId) => {
        const hash = hashRecoveryCode(code);
        const row = db
          .prepare(
            `SELECT code_hash FROM _angarika_admin_recovery_codes
              WHERE code_hash = ? AND user_id = ? AND used_at IS NULL`,
          )
          .get(hash, userId) as { readonly code_hash: string } | undefined;
        if (row === undefined) return false;
        db.prepare('UPDATE _angarika_admin_recovery_codes SET used_at = ? WHERE code_hash = ?').run(
          at,
          hash,
        );
        return true;
      },
    };
  }
}

/** Открывает SQLite Admin и доводит схему до актуальной версии. */
export function openAdminDatabase(options: {
  readonly databasePath: string;
  readonly busyTimeoutMs: number;
  readonly ownerId: string;
  readonly ownerUsername: string;
}): DatabaseSync {
  const db = new DatabaseSync(options.databasePath);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`PRAGMA busy_timeout = ${String(options.busyTimeoutMs)}`);
    migrateSchema(db, options);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Готовое хранилище: открывает БД и возвращает порт. */
export function createSqliteAdminStorage(
  options: SqliteAdminStorageOptions = {},
): SqliteAdminStorage {
  return new SqliteAdminStorage(options);
}

function migrateSchema(
  db: DatabaseSync,
  owner: { readonly ownerId: string; readonly ownerUsername: string },
): void {
  db.exec(`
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
  const version = readUserVersion(db);
  if (version < 2) {
    // v2: сессии получают публичный id и подсказку устройства, а хеш пароля
    // переезжает из env в SQLite. Миграция аддитивная: старые сессии остаются.
    transaction(db, () => {
      ensureColumn(db, '_angarika_admin_sessions', 'id', 'TEXT');
      ensureColumn(db, '_angarika_admin_sessions', 'ip', 'TEXT');
      ensureColumn(db, '_angarika_admin_sessions', 'user_agent', 'TEXT');
      db.exec(
        `UPDATE _angarika_admin_sessions
              SET id = lower(hex(randomblob(16)))
            WHERE id IS NULL`,
      );
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS _angarika_admin_sessions_id
             ON _angarika_admin_sessions(id)`,
      );
      db.exec('PRAGMA user_version = 2');
    });
  }
  if (version < 3) {
    // v3: второй фактор входа. Секрет TOTP живёт рядом с хешем пароля;
    // резервные коды хранятся только как SHA-256 и гасятся при использовании.
    transaction(db, () => {
      ensureColumn(db, '_angarika_admin_credentials', 'totp_secret', 'TEXT');
      ensureColumn(db, '_angarika_admin_credentials', 'totp_enabled_at', 'TEXT');
      db.exec(`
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
    transaction(db, () => {
      db.exec(`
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
      ensureColumn(db, '_angarika_admin_recovery_codes', 'user_id', 'TEXT');
      db.exec(
        `UPDATE _angarika_admin_recovery_codes
              SET user_id = '${owner.ownerId.replaceAll("'", "''")}'
            WHERE user_id IS NULL`,
      );
      db.prepare(
        `INSERT OR IGNORE INTO _angarika_admin_users
            (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
           SELECT ?, ?, password_hash, 'owner', totp_secret, totp_enabled_at, NULL, updated_at, updated_by
             FROM _angarika_admin_credentials WHERE id = 1`,
      ).run(owner.ownerId, owner.ownerUsername);
      db.exec('PRAGMA user_version = 4');
    });
  }
  if (version < 5) {
    // v5: защита от повторного использования TOTP-кода (replay): храним
    // последний успешно принятый шаг времени.
    transaction(db, () => {
      ensureColumn(db, '_angarika_admin_users', 'totp_last_used_step', 'INTEGER');
      db.exec('PRAGMA user_version = 5');
    });
  }
  if (version < 6) {
    // v6: в аудите храним логин актора: id может остаться у удалённой учётки,
    // журнал должен читаться через год без джойнов.
    transaction(db, () => {
      ensureColumn(db, '_angarika_admin_audit', 'actor_username', 'TEXT');
      db.exec(`PRAGMA user_version = ${String(ADMIN_SCHEMA_VERSION)}`);
    });
  }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Исходная ошибка важнее повторного ROLLBACK.
    }
    throw error;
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

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_username: string | null;
  readonly command_id: string;
  readonly request_id: string;
  readonly result: 'ok' | 'error';
  readonly error_code: string | null;
  readonly details_json: string | null;
}

function rowToAuditEvent(row: AuditRow): {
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
  return {
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    ...(row.actor_username === null ? {} : { actorUsername: row.actor_username }),
    commandId: row.command_id,
    requestId: row.request_id,
    result: row.result,
    ...(row.error_code === null ? {} : { errorCode: row.error_code }),
    ...(row.details_json === null ? {} : { details: JSON.parse(row.details_json) as unknown }),
  };
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}
