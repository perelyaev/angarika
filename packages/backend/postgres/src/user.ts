import type {
  CredentialRecord,
  CredentialStorePort,
  UserInsert,
  UserRecord,
  UserRole,
  UserStorePort,
} from '@angarika/db';
import type { PostgresQueryable } from './storage.js';
import { pgNumber, pgRequiredString, pgString } from './pg-values.js';

export interface PostgresUserStoreOptions {
  readonly table?: string;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class PostgresUserStore implements UserStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;

  constructor(pool: PostgresQueryable, options: PostgresUserStoreOptions = {}) {
    const table = options.table ?? 'angarika_user_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PostgresUserStore: table должен быть lower_snake_case');
    }
    this.#pool = pool;
    this.#table = table;
  }

  async init(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        id              TEXT PRIMARY KEY,
        username        TEXT NOT NULL UNIQUE,
        password_hash   TEXT NOT NULL,
        role            TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
        totp_secret     TEXT,
        totp_enabled_at BIGINT,
        disabled_at     BIGINT,
        created_at      BIGINT NOT NULL,
        created_by      TEXT NOT NULL
      )
    `);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.#table}_username ON ${this.#table}(username)`,
    );
  }

  async list(): Promise<readonly UserRecord[]> {
    const result = await this.#pool.query(
      `SELECT * FROM ${this.#table} ORDER BY created_at ASC, username ASC`,
    );
    return result.rows.map(rowToUser);
  }

  async get(id: string): Promise<UserRecord | undefined> {
    const result = await this.#pool.query(`SELECT * FROM ${this.#table} WHERE id = $1`, [id]);
    return result.rows[0] === undefined ? undefined : rowToUser(result.rows[0]);
  }

  async getByUsername(username: string): Promise<UserRecord | undefined> {
    const result = await this.#pool.query(`SELECT * FROM ${this.#table} WHERE username = $1`, [
      username,
    ]);
    return result.rows[0] === undefined ? undefined : rowToUser(result.rows[0]);
  }

  async insert(input: UserInsert): Promise<void> {
    await this.#pool.query(
      `INSERT INTO ${this.#table}
        (id, username, password_hash, role, totp_secret, totp_enabled_at, disabled_at, created_at, created_by)
       VALUES ($1, $2, $3, $4, NULL, NULL, NULL, $5, $6)`,
      [
        input.id,
        input.username,
        input.passwordHash,
        input.role ?? 'viewer',
        input.createdAt,
        input.createdBy,
      ],
    );
  }

  async updateRole(id: string, role: UserRole): Promise<void> {
    await this.#pool.query(`UPDATE ${this.#table} SET role = $1 WHERE id = $2`, [role, id]);
  }

  async updateDisabled(id: string, disabledAt: number | null): Promise<void> {
    await this.#pool.query(`UPDATE ${this.#table} SET disabled_at = $1 WHERE id = $2`, [
      disabledAt,
      id,
    ]);
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.#pool.query(`UPDATE ${this.#table} SET password_hash = $1 WHERE id = $2`, [
      passwordHash,
      id,
    ]);
  }

  async setTotpSecret(id: string, secret: string | null): Promise<void> {
    await this.#pool.query(`UPDATE ${this.#table} SET totp_secret = $1 WHERE id = $2`, [
      secret,
      id,
    ]);
  }

  async setTotpEnabled(id: string, enabledAt: number | null): Promise<void> {
    await this.#pool.query(`UPDATE ${this.#table} SET totp_enabled_at = $1 WHERE id = $2`, [
      enabledAt,
      id,
    ]);
  }

  async count(): Promise<number> {
    const result = await this.#pool.query(`SELECT COUNT(*) AS count FROM ${this.#table}`);
    return Number(result.rows[0]?.count ?? 0);
  }

  async ownerCount(): Promise<number> {
    const result = await this.#pool.query(
      `SELECT COUNT(*) AS count FROM ${this.#table}
        WHERE role = 'owner' AND disabled_at IS NULL`,
    );
    return Number(result.rows[0]?.count ?? 0);
  }
}

export async function createPostgresUserStore(
  pool: PostgresQueryable,
  options: PostgresUserStoreOptions = {},
): Promise<PostgresUserStore> {
  const store = new PostgresUserStore(pool, options);
  await store.init();
  return store;
}

export class PostgresCredentialStore implements CredentialStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;

  constructor(pool: PostgresQueryable, options: PostgresUserStoreOptions = {}) {
    this.#pool = pool;
    this.#table = options.table ?? 'angarika_user_store';
  }

  async get(userId: string): Promise<CredentialRecord | undefined> {
    const result = await this.#pool.query(
      `SELECT id, password_hash, totp_secret, totp_enabled_at FROM ${this.#table} WHERE id = $1`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      userId: pgRequiredString(row.id),
      passwordHash: pgRequiredString(row.password_hash),
      totpSecret: pgString(row.totp_secret),
      totpEnabledAt: row.totp_enabled_at === null ? null : pgNumber(row.totp_enabled_at),
    };
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    const result = await this.#pool.query(
      `UPDATE ${this.#table} SET password_hash = $1 WHERE id = $2 RETURNING id`,
      [passwordHash, userId],
    );
    if (result.rows.length === 0) throw new Error(`credential: ${userId} не найден`);
  }

  async setTotp(
    userId: string,
    update: { readonly secret: string | null; readonly enabledAt: number | null },
  ): Promise<void> {
    const result = await this.#pool.query(
      `UPDATE ${this.#table} SET totp_secret = $1, totp_enabled_at = $2
        WHERE id = $3 RETURNING id`,
      [update.secret, update.enabledAt, userId],
    );
    if (result.rows.length === 0) throw new Error(`credential: ${userId} не найден`);
  }
}

function rowToUser(row: Record<string, unknown>): UserRecord {
  return {
    id: pgRequiredString(row.id),
    username: pgRequiredString(row.username),
    passwordHash: pgRequiredString(row.password_hash),
    role: row.role === 'owner' || row.role === 'editor' ? row.role : 'viewer',
    totpSecret: pgString(row.totp_secret),
    totpEnabledAt: row.totp_enabled_at === null ? null : pgNumber(row.totp_enabled_at),
    disabledAt: row.disabled_at === null ? null : pgNumber(row.disabled_at),
    createdAt: pgNumber(row.created_at),
    createdBy: pgRequiredString(row.created_by),
  };
}
