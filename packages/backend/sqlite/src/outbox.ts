/* eslint-disable @typescript-eslint/require-await -- синхронный адаптер возвращает Promise по async-контракту порта. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  JsonValue,
  OutboxMessage,
  OutboxMessageInput,
  OutboxStats,
  OutboxStorePort,
} from '@angarika/db';

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;

export interface SqliteOutboxOptions {
  readonly db: DatabaseSync;
  readonly leaseMs?: number;
  readonly defaultMaxAttempts?: number;
  readonly now?: () => number;
}

interface OutboxRow {
  readonly id: string;
  readonly topic: string;
  readonly payload: string;
  readonly created_at: number;
  readonly available_at: number;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly last_error: string | null;
  readonly claimed_until: number;
  readonly completed: number;
}

/** Outbox в SQLite: таблица создаётся идемпотентно, без миграционного раннера. */
export class SqliteOutbox implements OutboxStorePort {
  readonly #db: DatabaseSync;
  readonly #leaseMs: number;
  readonly #defaultMaxAttempts: number;
  readonly #now: () => number;

  constructor(options: SqliteOutboxOptions) {
    this.#db = options.db;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#defaultMaxAttempts = options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#now = options.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS _angarika_outbox (
        id             TEXT PRIMARY KEY,
        topic          TEXT NOT NULL,
        payload        TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        available_at   INTEGER NOT NULL,
        attempts       INTEGER NOT NULL DEFAULT 0,
        max_attempts   INTEGER NOT NULL,
        last_error     TEXT,
        claimed_until  INTEGER NOT NULL DEFAULT 0,
        completed      INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS _angarika_outbox_ready
        ON _angarika_outbox(completed, available_at, claimed_until);
    `);
  }

  async enqueue(input: OutboxMessageInput, now = this.#now()): Promise<OutboxMessage> {
    if (input.topic.trim() === '') throw new TypeError('outbox: topic не может быть пустым');
    const maxAttempts = input.maxAttempts ?? this.#defaultMaxAttempts;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
      throw new RangeError('outbox: maxAttempts должен быть положительным целым');
    }
    const id = randomUUID();
    this.#db
      .prepare(
        `INSERT INTO _angarika_outbox
          (id, topic, payload, created_at, available_at, attempts, max_attempts, last_error, claimed_until, completed)
         VALUES (?, ?, ?, ?, ?, 0, ?, NULL, 0, 0)`,
      )
      .run(
        id,
        input.topic,
        JSON.stringify(input.payload),
        now,
        input.availableAt ?? now,
        maxAttempts,
      );
    return {
      id,
      topic: input.topic,
      payload: input.payload,
      createdAt: now,
      availableAt: input.availableAt ?? now,
      attempts: 0,
      maxAttempts,
      lastError: null,
    };
  }

  async claim(limit: number, now = this.#now()): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.#db
        .prepare(
          `SELECT id, topic, payload, created_at, available_at, attempts, max_attempts,
                  last_error, claimed_until, completed
             FROM _angarika_outbox
            WHERE completed = 0 AND attempts < max_attempts
              AND available_at <= ? AND claimed_until <= ?
            ORDER BY available_at ASC, created_at ASC
            LIMIT ?`,
        )
        .all(now, now, limit) as unknown as readonly OutboxRow[];
      const update = this.#db.prepare(
        `UPDATE _angarika_outbox
            SET attempts = attempts + 1, claimed_until = ?
          WHERE id = ?`,
      );
      for (const row of rows) update.run(now + this.#leaseMs, row.id);
      this.#db.exec('COMMIT');
      return rows.map((row) => ({
        ...rowToMessage(row),
        attempts: row.attempts + 1,
      }));
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // Исходная ошибка важнее повторного ROLLBACK.
      }
      throw error;
    }
  }

  async complete(id: string): Promise<void> {
    this.#db.prepare('DELETE FROM _angarika_outbox WHERE id = ?').run(id);
  }

  async fail(id: string, error: string, retryAt: number): Promise<void> {
    this.#db
      .prepare(
        `UPDATE _angarika_outbox
            SET last_error = ?, available_at = ?, claimed_until = 0
          WHERE id = ?`,
      )
      .run(error, retryAt, id);
  }

  async listDead(limit: number): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const rows = this.#db
      .prepare(
        `SELECT id, topic, payload, created_at, available_at, attempts, max_attempts,
                last_error, claimed_until, completed
           FROM _angarika_outbox
          WHERE completed = 0 AND attempts >= max_attempts
          ORDER BY created_at ASC
          LIMIT ?`,
      )
      .all(limit) as unknown as readonly OutboxRow[];
    return rows.map(rowToMessage);
  }

  async stats(now = this.#now()): Promise<OutboxStats> {
    const row = this.#db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN attempts < max_attempts THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN attempts < max_attempts AND available_at <= ? AND claimed_until <= ?
                             THEN 1 ELSE 0 END), 0) AS ready,
           COALESCE(SUM(CASE WHEN attempts >= max_attempts THEN 1 ELSE 0 END), 0) AS dead
         FROM _angarika_outbox
        WHERE completed = 0`,
      )
      .get(now, now) as { readonly pending: number; readonly ready: number; readonly dead: number };
    return { pending: row.pending, ready: row.ready, dead: row.dead };
  }
}

export function createSqliteOutbox(options: SqliteOutboxOptions): SqliteOutbox {
  return new SqliteOutbox(options);
}

function rowToMessage(row: OutboxRow): OutboxMessage {
  return {
    id: row.id,
    topic: row.topic,
    payload: JSON.parse(row.payload) as JsonValue,
    createdAt: row.created_at,
    availableAt: row.available_at,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
  };
}
