/* eslint-disable @typescript-eslint/require-await -- синхронный адаптер возвращает Promise по async-контракту порта. */
import type { DatabaseSync } from 'node:sqlite';
import type {
  IdempotencyBegin,
  IdempotencyBeginInput,
  IdempotencyCompleteInput,
  IdempotencyRecord,
  IdempotencyStatus,
  IdempotencyStorePort,
  JsonValue,
} from '@angarika/db';

export interface SqliteIdempotencyOptions {
  readonly db: DatabaseSync;
  readonly now?: () => number;
}

interface IdempotencyRow {
  readonly scope: string;
  readonly key: string;
  readonly request_hash: string;
  readonly status: IdempotencyStatus;
  readonly response: string | null;
  readonly created_at: number;
  readonly expires_at: number;
}

/** Идемпотентность в SQLite: уникальный (scope, key), ответ хранится JSON. */
export class SqliteIdempotencyStore implements IdempotencyStorePort {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(options: SqliteIdempotencyOptions) {
    this.#db = options.db;
    this.#now = options.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS _angarika_idempotency (
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status       TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
        response     TEXT,
        created_at   INTEGER NOT NULL,
        expires_at   INTEGER NOT NULL,
        PRIMARY KEY (scope, key)
      );
      CREATE INDEX IF NOT EXISTS _angarika_idempotency_expires
        ON _angarika_idempotency(expires_at);
    `);
  }

  async begin(input: IdempotencyBeginInput): Promise<IdempotencyBegin> {
    const now = input.now ?? this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db
        .prepare(
          'DELETE FROM _angarika_idempotency WHERE scope = ? AND key = ? AND expires_at <= ?',
        )
        .run(input.scope, input.key, now);
      const existing = this.#db
        .prepare(
          `SELECT scope, key, request_hash, status, response, created_at, expires_at
             FROM _angarika_idempotency WHERE scope = ? AND key = ?`,
        )
        .get(input.scope, input.key) as IdempotencyRow | undefined;
      if (existing !== undefined) {
        if (existing.request_hash !== input.requestHash) {
          this.#db.exec('COMMIT');
          return { kind: 'conflict' };
        }
        if (existing.status === 'completed') {
          this.#db.exec('COMMIT');
          return {
            kind: 'replay',
            response:
              existing.response === null ? null : (JSON.parse(existing.response) as JsonValue),
          };
        }
        if (existing.status === 'in_progress') {
          this.#db.exec('COMMIT');
          return { kind: 'in_progress' };
        }
        this.#db
          .prepare('DELETE FROM _angarika_idempotency WHERE scope = ? AND key = ?')
          .run(input.scope, input.key);
      }
      this.#db
        .prepare(
          `INSERT INTO _angarika_idempotency
            (scope, key, request_hash, status, response, created_at, expires_at)
           VALUES (?, ?, ?, 'in_progress', NULL, ?, ?)`,
        )
        .run(input.scope, input.key, input.requestHash, now, input.expiresAt);
      this.#db.exec('COMMIT');
      return { kind: 'started' };
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }

  async complete(input: IdempotencyCompleteInput): Promise<void> {
    this.#db
      .prepare(
        `UPDATE _angarika_idempotency
            SET status = 'completed', response = ?
          WHERE scope = ? AND key = ?`,
      )
      .run(JSON.stringify(input.response), input.scope, input.key);
  }

  async fail(scope: string, key: string): Promise<void> {
    this.#db
      .prepare("UPDATE _angarika_idempotency SET status = 'failed' WHERE scope = ? AND key = ?")
      .run(scope, key);
  }

  async get(scope: string, key: string): Promise<IdempotencyRecord | undefined> {
    const row = this.#db
      .prepare(
        `SELECT scope, key, request_hash, status, response, created_at, expires_at
           FROM _angarika_idempotency WHERE scope = ? AND key = ?`,
      )
      .get(scope, key) as IdempotencyRow | undefined;
    if (row === undefined) return undefined;
    return {
      scope: row.scope,
      key: row.key,
      requestHash: row.request_hash,
      status: row.status,
      response: row.response === null ? null : (JSON.parse(row.response) as JsonValue),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  async prune(now = this.#now()): Promise<number> {
    return Number(
      this.#db.prepare('DELETE FROM _angarika_idempotency WHERE expires_at <= ?').run(now).changes,
    );
  }
}

export function createSqliteIdempotencyStore(
  options: SqliteIdempotencyOptions,
): SqliteIdempotencyStore {
  return new SqliteIdempotencyStore(options);
}
