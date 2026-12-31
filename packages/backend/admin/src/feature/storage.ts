import { DatabaseSync } from 'node:sqlite';

/** Версия схемы Admin в SQLite; растёт только аддитивными миграциями. */
export const ADMIN_SCHEMA_VERSION = 6;

export interface AdminDatabaseOptions {
  readonly databasePath: string;
  readonly busyTimeoutMs: number;
  readonly ownerId: string;
  readonly ownerUsername: string;
}

/** Открывает SQLite Admin и доводит схему до актуальной версии. */
export function openAdminDatabase(options: AdminDatabaseOptions): DatabaseSync {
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

function migrateSchema(db: DatabaseSync, owner: AdminDatabaseOptions): void {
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
