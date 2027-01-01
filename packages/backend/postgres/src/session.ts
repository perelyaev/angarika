import type {
  SessionLookupResult,
  SessionRecord,
  SessionStorePort,
  SessionSummaryRecord,
} from '@angarika/db';
import type { PostgresQueryable } from './storage.js';
import { pgNumber, pgRequiredString, pgString } from './pg-values.js';

export interface PostgresSessionStoreOptions {
  readonly table?: string;
  readonly now?: () => number;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class PostgresSessionStore implements SessionStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;
  readonly #now: () => number;

  constructor(pool: PostgresQueryable, options: PostgresSessionStoreOptions = {}) {
    const table = options.table ?? 'angarika_session_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PostgresSessionStore: table должен быть lower_snake_case');
    }
    this.#pool = pool;
    this.#table = table;
    this.#now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        token_hash   TEXT PRIMARY KEY,
        id           TEXT NOT NULL,
        actor_id     TEXT NOT NULL,
        csrf_token   TEXT NOT NULL,
        created_at   BIGINT NOT NULL,
        expires_at   BIGINT NOT NULL,
        ip           TEXT,
        user_agent   TEXT
      )
    `);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.#table}_actor ON ${this.#table}(actor_id)`,
    );
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.#table}_expires ON ${this.#table}(expires_at)`,
    );
  }

  async create(record: SessionRecord): Promise<void> {
    await this.#pool.query(
      `INSERT INTO ${this.#table}
        (token_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (token_hash) DO UPDATE SET
         id = EXCLUDED.id, actor_id = EXCLUDED.actor_id, csrf_token = EXCLUDED.csrf_token,
         created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at,
         ip = EXCLUDED.ip, user_agent = EXCLUDED.user_agent`,
      [
        record.tokenHash,
        record.id,
        record.actorId,
        record.csrfToken,
        record.createdAt,
        record.expiresAt,
        record.ip,
        record.userAgent,
      ],
    );
  }

  async find(tokenHash: string, now = this.#now()): Promise<SessionLookupResult> {
    const result = await this.#pool.query(
      `SELECT token_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent
         FROM ${this.#table} WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (row === undefined) return { kind: 'missing' };
    if (Number(row.expires_at) <= now) {
      await this.delete(tokenHash);
      return { kind: 'expired' };
    }
    return {
      kind: 'valid',
      record: {
        tokenHash: pgRequiredString(row.token_hash),
        id: pgRequiredString(row.id),
        actorId: pgRequiredString(row.actor_id),
        csrfToken: pgRequiredString(row.csrf_token),
        createdAt: pgNumber(row.created_at),
        expiresAt: pgNumber(row.expires_at),
        ip: pgString(row.ip),
        userAgent: pgString(row.user_agent),
      },
    };
  }

  async delete(tokenHash: string): Promise<void> {
    await this.#pool.query(`DELETE FROM ${this.#table} WHERE token_hash = $1`, [tokenHash]);
  }

  async deleteExpired(now = this.#now()): Promise<number> {
    const result = await this.#pool.query(
      `DELETE FROM ${this.#table} WHERE expires_at <= $1 RETURNING token_hash`,
      [now],
    );
    return result.rows.length;
  }

  async list(
    actorId?: string,
    currentSessionId?: string,
    now = this.#now(),
  ): Promise<readonly SessionSummaryRecord[]> {
    const result = await this.#pool.query(
      `SELECT id, created_at, expires_at, ip, user_agent FROM ${this.#table}
        WHERE expires_at > $1 AND ($2::text IS NULL OR actor_id = $2)
        ORDER BY created_at DESC`,
      [now, actorId ?? null],
    );
    return result.rows.map((row) => ({
      id: pgRequiredString(row.id),
      createdAt: pgNumber(row.created_at),
      expiresAt: pgNumber(row.expires_at),
      ip: pgString(row.ip),
      userAgent: pgString(row.user_agent),
      ...(currentSessionId === undefined
        ? {}
        : { current: pgRequiredString(row.id) === currentSessionId }),
    }));
  }

  async revokeOne(sessionId: string, actorId?: string): Promise<number> {
    const result = await this.#pool.query(
      `DELETE FROM ${this.#table}
        WHERE id = $1 AND ($2::text IS NULL OR actor_id = $2)
        RETURNING token_hash`,
      [sessionId, actorId ?? null],
    );
    return result.rows.length;
  }

  async revokeAll(actorId: string): Promise<number> {
    const result = await this.#pool.query(
      `DELETE FROM ${this.#table} WHERE actor_id = $1 RETURNING token_hash`,
      [actorId],
    );
    return result.rows.length;
  }

  async revokeOthers(actorId: string, keepSessionId?: string): Promise<number> {
    const result = await this.#pool.query(
      `DELETE FROM ${this.#table}
        WHERE actor_id = $1 AND ($2::text IS NULL OR id <> $2)
        RETURNING token_hash`,
      [actorId, keepSessionId ?? null],
    );
    return result.rows.length;
  }
}

export async function createPostgresSessionStore(
  pool: PostgresQueryable,
  options: PostgresSessionStoreOptions = {},
): Promise<PostgresSessionStore> {
  const store = new PostgresSessionStore(pool, options);
  await store.init();
  return store;
}
