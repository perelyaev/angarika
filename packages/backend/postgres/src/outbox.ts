import { randomUUID } from 'node:crypto';
import type {
  JsonValue,
  OutboxMessage,
  OutboxMessageInput,
  OutboxStats,
  OutboxStorePort,
} from '@angarika/db';
import type { PostgresQueryable } from './storage.js';

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export interface PostgresOutboxOptions {
  readonly table?: string;
  readonly leaseMs?: number;
  readonly defaultMaxAttempts?: number;
  readonly now?: () => number;
}

/** Outbox в PostgreSQL: claim — один атомарный UPDATE ... RETURNING. */
export class PostgresOutbox implements OutboxStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;
  readonly #leaseMs: number;
  readonly #defaultMaxAttempts: number;
  readonly #now: () => number;

  constructor(pool: PostgresQueryable, options: PostgresOutboxOptions = {}) {
    const table = options.table ?? 'angarika_outbox';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PostgresOutbox: table должен быть lower_snake_case идентификатором');
    }
    this.#pool = pool;
    this.#table = table;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#defaultMaxAttempts = options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        id             TEXT PRIMARY KEY,
        topic          TEXT NOT NULL,
        payload        TEXT NOT NULL,
        created_at     BIGINT NOT NULL,
        available_at   BIGINT NOT NULL,
        attempts       INTEGER NOT NULL DEFAULT 0,
        max_attempts   INTEGER NOT NULL,
        last_error     TEXT,
        claimed_until  BIGINT NOT NULL DEFAULT 0,
        completed      BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);
    await this.#pool.query(`
      CREATE INDEX IF NOT EXISTS ${this.#table}_ready
        ON ${this.#table}(completed, available_at, claimed_until)
    `);
  }

  async enqueue(input: OutboxMessageInput, now = this.#now()): Promise<OutboxMessage> {
    if (input.topic.trim() === '') throw new TypeError('outbox: topic не может быть пустым');
    const maxAttempts = input.maxAttempts ?? this.#defaultMaxAttempts;
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
      throw new RangeError('outbox: maxAttempts должен быть положительным целым');
    }
    const id = randomUUID();
    const availableAt = input.availableAt ?? now;
    await this.#pool.query(
      `INSERT INTO ${this.#table}
        (id, topic, payload, created_at, available_at, attempts, max_attempts, last_error, claimed_until, completed)
       VALUES ($1, $2, $3, $4, $5, 0, $6, NULL, 0, FALSE)`,
      [id, input.topic, JSON.stringify(input.payload), now, availableAt, maxAttempts],
    );
    return {
      id,
      topic: input.topic,
      payload: input.payload,
      createdAt: now,
      availableAt,
      attempts: 0,
      maxAttempts,
      lastError: null,
    };
  }

  async claim(limit: number, now = this.#now()): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const result = await this.#pool.query(
      `WITH picked AS (
         SELECT id FROM ${this.#table}
          WHERE completed = FALSE AND attempts < max_attempts
            AND available_at <= $2 AND claimed_until <= $2
          ORDER BY available_at ASC, created_at ASC
          LIMIT $3
          FOR UPDATE SKIP LOCKED
       )
       UPDATE ${this.#table} AS outbox
          SET attempts = outbox.attempts + 1, claimed_until = $1
         FROM picked
        WHERE outbox.id = picked.id
        RETURNING outbox.id, outbox.topic, outbox.payload, outbox.created_at,
                  outbox.available_at, outbox.attempts, outbox.max_attempts, outbox.last_error`,
      [now + this.#leaseMs, now, limit],
    );
    return result.rows.map(rowToMessage);
  }

  async complete(id: string): Promise<void> {
    await this.#pool.query(`DELETE FROM ${this.#table} WHERE id = $1`, [id]);
  }

  async fail(id: string, error: string, retryAt: number): Promise<void> {
    await this.#pool.query(
      `UPDATE ${this.#table}
          SET last_error = $1, available_at = $2, claimed_until = 0
        WHERE id = $3`,
      [error, retryAt, id],
    );
  }

  async listDead(limit: number): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const result = await this.#pool.query(
      `SELECT id, topic, payload, created_at, available_at, attempts, max_attempts, last_error
         FROM ${this.#table}
        WHERE completed = FALSE AND attempts >= max_attempts
        ORDER BY created_at ASC
        LIMIT $1`,
      [limit],
    );
    return result.rows.map(rowToMessage);
  }

  async stats(now = this.#now()): Promise<OutboxStats> {
    const result = await this.#pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE attempts < max_attempts) AS pending,
         COUNT(*) FILTER (WHERE attempts < max_attempts AND available_at <= $1 AND claimed_until <= $1) AS ready,
         COUNT(*) FILTER (WHERE attempts >= max_attempts) AS dead
       FROM ${this.#table}
      WHERE completed = FALSE`,
      [now],
    );
    const row = result.rows[0] ?? {};
    return {
      pending: Number(row.pending ?? 0),
      ready: Number(row.ready ?? 0),
      dead: Number(row.dead ?? 0),
    };
  }
}

export async function createPostgresOutbox(
  pool: PostgresQueryable,
  options: PostgresOutboxOptions = {},
): Promise<PostgresOutbox> {
  const outbox = new PostgresOutbox(pool, options);
  await outbox.init();
  return outbox;
}

/**
 * Outbox, привязанный к конкретному соединению.
 *
 * `PostgresUnitOfWork` обязан передавать `work` именно такой outbox: обычный
 * `PostgresOutbox` держит пул и на каждый запрос берёт новое соединение, а
 * значит его записи уходят вне открытой транзакции и не откатываются вместе
 * с ней. Схема таблицы та же, `init` не нужен — таблицу создаёт пул-версия.
 */
export function postgresOutboxOnClient(
  client: PostgresQueryable,
  options: PostgresOutboxOptions = {},
): PostgresOutbox {
  return new PostgresOutbox(client, options);
}

function rowToMessage(row: Record<string, unknown>): OutboxMessage {
  return {
    id: String(row.id),
    topic: String(row.topic),
    payload: JSON.parse(String(row.payload)) as JsonValue,
    createdAt: Number(row.created_at),
    availableAt: Number(row.available_at),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    lastError: typeof row.last_error === 'string' ? row.last_error : null,
  };
}
