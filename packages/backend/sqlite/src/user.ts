/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
import type { DatabaseSync } from 'node:sqlite';
import type {
  CredentialRecord,
  CredentialStorePort,
  UserInsert,
  UserRecord,
  UserRole,
  UserStorePort,
} from '@angarika/db';

export interface SqliteUserStoreOptions {
  readonly db: DatabaseSync;
  readonly table?: string;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class SqliteUserStore implements UserStorePort {
  readonly #db: DatabaseSync;
  readonly #table: string;

  constructor(options: SqliteUserStoreOptions) {
    const table = options.table ?? 'angarika_user_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('SqliteUserStore: table должен быть lower_snake_case');
    }
    this.#db = options.db;
    this.#table = table;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        id             TEXT PRIMARY KEY,
        username       TEXT NOT NULL UNIQUE,
        password_hash  TEXT NOT NULL,
        role           TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
        totp_secret    TEXT,
        totp_enabled_at INTEGER,
        disabled_at    INTEGER,
        created_at     INTEGER NOT NULL,
        created_by     TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ${table}_username ON ${table}(username);
    `);
  }

  async list(): Promise<readonly UserRecord[]> {
    const rows = this.#db
      .prepare(`SELECT * FROM ${this.#table} ORDER BY created_at ASC, username ASC`)
      .all() as unknown as readonly UserRow[];
    return rows.map(rowToUser);
  }

  async get(id: string): Promise<UserRecord | undefined> {
    const row = this.#db.prepare(`SELECT * FROM ${this.#table} WHERE id = ?`).get(id) as
      UserRow | undefined;
    return row === undefined ? undefined : rowToUser(row);
  }

  async getByUsername(username: string): Promise<UserRecord | undefined> {
    const row = this.#db
      .prepare(`SELECT * FROM ${this.#table} WHERE username = ?`)
      .get(username) as UserRow | undefined;
    return row === undefined ? undefined : rowToUser(row);
  }

  async insert(input: UserInsert): Promise<void> {
    this.#db
      .prepare(
        `INSERT INTO ${this.#table}
          (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        input.id,
        input.username,
        input.passwordHash,
        input.role ?? 'viewer',
        input.createdAt,
        input.createdBy,
      );
  }

  async updateRole(id: string, role: UserRole): Promise<void> {
    this.#db.prepare(`UPDATE ${this.#table} SET role = ? WHERE id = ?`).run(role, id);
  }

  async updateDisabled(id: string, disabledAt: number | null): Promise<void> {
    this.#db.prepare(`UPDATE ${this.#table} SET disabled_at = ? WHERE id = ?`).run(disabledAt, id);
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    this.#db
      .prepare(`UPDATE ${this.#table} SET password_hash = ? WHERE id = ?`)
      .run(passwordHash, id);
  }

  async setTotpSecret(id: string, secret: string | null): Promise<void> {
    this.#db.prepare(`UPDATE ${this.#table} SET totp_secret = ? WHERE id = ?`).run(secret, id);
  }

  async setTotpEnabled(id: string, enabledAt: number | null): Promise<void> {
    this.#db
      .prepare(`UPDATE ${this.#table} SET totp_enabled_at = ? WHERE id = ?`)
      .run(enabledAt, id);
  }

  async count(): Promise<number> {
    const row = this.#db.prepare(`SELECT COUNT(*) AS count FROM ${this.#table}`).get() as {
      readonly count: number;
    };
    return Number(row.count);
  }

  async ownerCount(): Promise<number> {
    const row = this.#db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${this.#table}
          WHERE role = 'owner' AND disabled_at IS NULL`,
      )
      .get() as { readonly count: number };
    return Number(row.count);
  }
}

export function createSqliteUserStore(options: SqliteUserStoreOptions): SqliteUserStore {
  return new SqliteUserStore(options);
}

/** Credential-порт поверх той же таблицы пользователей. */
export class SqliteCredentialStore implements CredentialStorePort {
  readonly #db: DatabaseSync;
  readonly #table: string;

  constructor(options: SqliteUserStoreOptions) {
    this.#db = options.db;
    this.#table = options.table ?? 'angarika_user_store';
  }

  async get(userId: string): Promise<CredentialRecord | undefined> {
    const row = this.#db
      .prepare(
        `SELECT id, password_hash, totp_secret, totp_enabled_at FROM ${this.#table} WHERE id = ?`,
      )
      .get(userId) as
      | {
          readonly id: string;
          readonly password_hash: string;
          readonly totp_secret: string | null;
          readonly totp_enabled_at: number | null;
        }
      | undefined;
    if (row === undefined) return undefined;
    return {
      userId: row.id,
      passwordHash: row.password_hash,
      totpSecret: row.totp_secret,
      totpEnabledAt: row.totp_enabled_at === null ? null : Number(row.totp_enabled_at),
    };
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    const changed = Number(
      this.#db
        .prepare(`UPDATE ${this.#table} SET password_hash = ? WHERE id = ?`)
        .run(passwordHash, userId).changes,
    );
    if (changed === 0) throw new Error(`credential: ${userId} не найден`);
  }

  async setTotp(
    userId: string,
    update: { readonly secret: string | null; readonly enabledAt: number | null },
  ): Promise<void> {
    const changed = Number(
      this.#db
        .prepare(`UPDATE ${this.#table} SET totp_secret = ?, totp_enabled_at = ? WHERE id = ?`)
        .run(update.secret, update.enabledAt, userId).changes,
    );
    if (changed === 0) throw new Error(`credential: ${userId} не найден`);
  }
}

interface UserRow {
  readonly id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly role: UserRole;
  readonly totp_secret: string | null;
  readonly totp_enabled_at: number | null;
  readonly disabled_at: number | null;
  readonly created_at: number;
  readonly created_by: string;
}

function rowToUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    role: row.role,
    totpSecret: row.totp_secret,
    totpEnabledAt: row.totp_enabled_at === null ? null : Number(row.totp_enabled_at),
    disabledAt: row.disabled_at === null ? null : Number(row.disabled_at),
    createdAt: Number(row.created_at),
    createdBy: row.created_by,
  };
}
