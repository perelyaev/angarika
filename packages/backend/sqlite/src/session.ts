/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
import type { DatabaseSync } from 'node:sqlite';
import type {
  SessionLookupResult,
  SessionRecord,
  SessionStorePort,
  SessionSummaryRecord,
} from '@angarika/db';

export interface SqliteSessionStoreOptions {
  readonly db: DatabaseSync;
  readonly table?: string;
  readonly now?: () => number;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class SqliteSessionStore implements SessionStorePort {
  readonly #db: DatabaseSync;
  readonly #table: string;
  readonly #now: () => number;

  constructor(options: SqliteSessionStoreOptions) {
    const table = options.table ?? 'angarika_session_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('SqliteSessionStore: table должен быть lower_snake_case');
    }
    this.#db = options.db;
    this.#table = table;
    this.#now = options.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        token_hash   TEXT PRIMARY KEY,
        id           TEXT NOT NULL,
        actor_id     TEXT NOT NULL,
        csrf_token   TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL,
        ip           TEXT,
        user_agent   TEXT
      );
      CREATE INDEX IF NOT EXISTS ${table}_actor ON ${table}(actor_id);
      CREATE INDEX IF NOT EXISTS ${table}_expires ON ${table}(expires_at);
    `);
  }

  async create(record: SessionRecord): Promise<void> {
    this.#db
      .prepare(
        `INSERT INTO ${this.#table}
          (token_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(token_hash) DO UPDATE SET
           id = excluded.id, actor_id = excluded.actor_id, csrf_token = excluded.csrf_token,
           created_at = excluded.created_at, expires_at = excluded.expires_at,
           ip = excluded.ip, user_agent = excluded.user_agent`,
      )
      .run(
        record.tokenHash,
        record.id,
        record.actorId,
        record.csrfToken,
        record.createdAt,
        record.expiresAt,
        record.ip,
        record.userAgent,
      );
  }

  async find(tokenHash: string, now = this.#now()): Promise<SessionLookupResult> {
    const row = this.#db
      .prepare(`SELECT * FROM ${this.#table} WHERE token_hash = ?`)
      .get(tokenHash) as SessionRow | undefined;
    if (row === undefined) return { kind: 'missing' };
    if (Number(row.expires_at) <= now) {
      await this.delete(tokenHash);
      return { kind: 'expired' };
    }
    return { kind: 'valid', record: rowToRecord(row) };
  }

  async delete(tokenHash: string): Promise<void> {
    this.#db.prepare(`DELETE FROM ${this.#table} WHERE token_hash = ?`).run(tokenHash);
  }

  async deleteExpired(now = this.#now()): Promise<number> {
    return Number(
      this.#db.prepare(`DELETE FROM ${this.#table} WHERE expires_at <= ?`).run(now).changes,
    );
  }

  async list(
    actorId?: string,
    currentSessionId?: string,
    now = this.#now(),
  ): Promise<readonly SessionSummaryRecord[]> {
    const rows = this.#db
      .prepare(
        `SELECT id, created_at, expires_at, ip, user_agent FROM ${this.#table}
          WHERE expires_at > ? AND (? IS NULL OR actor_id = ?)
          ORDER BY created_at DESC`,
      )
      .all(now, actorId ?? null, actorId ?? null) as unknown as readonly SessionSummaryRow[];
    return rows.map((row) => ({
      id: row.id,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      ip: row.ip,
      userAgent: row.user_agent,
      ...(currentSessionId === undefined ? {} : { current: row.id === currentSessionId }),
    }));
  }

  async revokeOne(sessionId: string, actorId?: string): Promise<number> {
    return Number(
      this.#db
        .prepare(`DELETE FROM ${this.#table} WHERE id = ? AND (? IS NULL OR actor_id = ?)`)
        .run(sessionId, actorId ?? null, actorId ?? null).changes,
    );
  }

  async revokeAll(actorId: string): Promise<number> {
    return Number(
      this.#db.prepare(`DELETE FROM ${this.#table} WHERE actor_id = ?`).run(actorId).changes,
    );
  }

  async revokeOthers(actorId: string, keepSessionId?: string): Promise<number> {
    return Number(
      this.#db
        .prepare(
          `DELETE FROM ${this.#table}
            WHERE actor_id = ? AND (? IS NULL OR id <> ?)`,
        )
        .run(actorId, keepSessionId ?? null, keepSessionId ?? null).changes,
    );
  }
}

export function createSqliteSessionStore(options: SqliteSessionStoreOptions): SqliteSessionStore {
  return new SqliteSessionStore(options);
}

interface SessionRow {
  readonly token_hash: string;
  readonly id: string;
  readonly actor_id: string;
  readonly csrf_token: string;
  readonly created_at: number;
  readonly expires_at: number;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

interface SessionSummaryRow {
  readonly id: string;
  readonly created_at: number;
  readonly expires_at: number;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

function rowToRecord(row: SessionRow): SessionRecord {
  return {
    tokenHash: row.token_hash,
    id: row.id,
    actorId: row.actor_id,
    csrfToken: row.csrf_token,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ip: row.ip,
    userAgent: row.user_agent,
  };
}
