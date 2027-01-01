import type { DatabaseSync } from 'node:sqlite';
import { AdminCommandError, type AdminRole, type AdminUserSummary } from '../index.js';
import { isPromiseLike, type MaybePromise } from './maybe-promise.js';

export interface UserRow {
  readonly id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly role: string;
  readonly totp_secret: string | null;
  readonly totp_enabled_at: string | null;
  readonly disabled_at: string | null;
  readonly created_at: string;
  readonly created_by: string;
}

export interface CreateUserRecord {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: AdminRole;
  readonly createdAt: string;
  readonly createdBy: string;
}

const USER_COLUMNS = `id, username, password_hash, role, totp_secret, totp_enabled_at,
                      disabled_at, created_at, created_by`;

/** Роли Admin; неизвестное значение из старой базы трактуется как viewer. */
export function isAdminRole(value: string): value is AdminRole {
  return value === 'owner' || value === 'editor' || value === 'viewer';
}

/**
 * Порт пользователей/RBAC поверх SQLite Admin. Пароли и TOTP-секреты
 * приходят/уходят уже в хранимом виде: хеширование и шифрование — выше.
 */
export class AdminUserStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  list(): MaybePromise<readonly UserRow[]> {
    return this.#db
      .prepare(
        `SELECT ${USER_COLUMNS}
           FROM _angarika_admin_users
          ORDER BY created_at ASC, username ASC`,
      )
      .all() as unknown as readonly UserRow[];
  }

  read(id: string): MaybePromise<UserRow | undefined> {
    return this.#db
      .prepare(`SELECT ${USER_COLUMNS} FROM _angarika_admin_users WHERE id = ?`)
      .get(id) as UserRow | undefined;
  }

  readByName(username: string): MaybePromise<UserRow | undefined> {
    return this.#db
      .prepare(`SELECT ${USER_COLUMNS} FROM _angarika_admin_users WHERE username = ?`)
      .get(username) as UserRow | undefined;
  }

  require(id: string): MaybePromise<UserRow> {
    const user = this.read(id);
    if (isPromiseLike(user)) {
      return user.then((row) => {
        if (row === undefined) throw new AdminCommandError('not_found', 'Пользователь не найден');
        return row;
      });
    }
    if (user === undefined) throw new AdminCommandError('not_found', 'Пользователь не найден');
    return user;
  }

  insert(record: CreateUserRecord): MaybePromise<void> {
    this.#db
      .prepare(
        `INSERT INTO _angarika_admin_users
          (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        record.id,
        record.username,
        record.passwordHash,
        record.role,
        record.createdAt,
        record.createdBy,
      );
  }

  updateRole(id: string, role: AdminRole): MaybePromise<void> {
    this.#db.prepare('UPDATE _angarika_admin_users SET role = ? WHERE id = ?').run(role, id);
  }

  updateDisabled(id: string, disabledAt: string | null): MaybePromise<void> {
    this.#db
      .prepare('UPDATE _angarika_admin_users SET disabled_at = ? WHERE id = ?')
      .run(disabledAt, id);
  }

  updatePasswordHash(id: string, passwordHash: string): MaybePromise<void> {
    this.#db
      .prepare('UPDATE _angarika_admin_users SET password_hash = ? WHERE id = ?')
      .run(passwordHash, id);
  }

  /**
   * Условно заменяет TOTP-секрет (ленивое шифрование старых баз).
   * Возвращает число изменённых строк: 0 — строку уже перезаписали.
   */
  replaceTotpSecretIfUnchanged(
    id: string,
    expectedSecret: string,
    nextSecret: string,
  ): MaybePromise<number> {
    return Number(
      this.#db
        .prepare(
          'UPDATE _angarika_admin_users SET totp_secret = ? WHERE id = ? AND totp_secret = ?',
        )
        .run(nextSecret, id, expectedSecret).changes,
    );
  }

  /** Количество активных владельцев: защита от разжалования последнего. */
  ownerCount(): MaybePromise<number> {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS count FROM _angarika_admin_users WHERE role = 'owner' AND disabled_at IS NULL",
      )
      .get() as { readonly count: number };
    return row.count;
  }

  count(): MaybePromise<number> {
    const row = this.#db.prepare('SELECT COUNT(*) AS count FROM _angarika_admin_users').get() as {
      readonly count: number;
    };
    return row.count;
  }

  summary(row: UserRow): AdminUserSummary {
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
}
