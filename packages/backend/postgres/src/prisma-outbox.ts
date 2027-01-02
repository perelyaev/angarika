import { randomUUID } from 'node:crypto';
import type {
  JsonValue,
  OutboxMessage,
  OutboxMessageInput,
  OutboxStats,
  OutboxStorePort,
} from '@angarika/db';
import type {
  PrismaClientLike,
  PrismaScopedOutbox,
  PrismaTransactionLike,
} from './prisma-unit-of-work.js';

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export interface PrismaOutboxOptions {
  readonly table?: string;
  readonly leaseMs?: number;
  readonly defaultMaxAttempts?: number;
  readonly now?: () => number;
}

/**
 * Исполнитель SQL: либо клиент Prisma (каждый вызов — своя короткая
 * транзакция), либо уже открытая транзакция `tx` из `$transaction`.
 */
type PrismaSqlRunner = PrismaClientLike | PrismaTransactionLike;

/**
 * Outbox поверх Prisma: тот же SQL, что у `PostgresOutbox`, но через
 * `$queryRawUnsafe`.
 *
 * Отдельный класс, а не обёртка над `PostgresOutbox`, потому что у Prisma нет
 * `query()`-совместимого объекта: транзакция отдаёт только `$executeRawUnsafe`
 * и `$queryRawUnsafe`. Схема таблицы совпадает с PostgreSQL-адаптером, поэтому
 * оба адаптера могут работать с одной таблицей.
 */
export class PrismaOutbox implements OutboxStorePort {
  readonly #runner: PrismaSqlRunner;
  readonly #table: string;
  readonly #leaseMs: number;
  readonly #defaultMaxAttempts: number;
  readonly #now: () => number;

  constructor(runner: PrismaSqlRunner, options: PrismaOutboxOptions = {}) {
    const table = options.table ?? 'angarika_outbox';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PrismaOutbox: table должен быть lower_snake_case идентификатором');
    }
    this.#runner = runner;
    this.#table = table;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#defaultMaxAttempts = options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.#now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await this.#exec(`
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
    await this.#exec(`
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
    await this.#exec(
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
    const rows = await this.#query(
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
    return rows.map(rowToMessage);
  }

  async complete(id: string): Promise<void> {
    await this.#exec(`DELETE FROM ${this.#table} WHERE id = $1`, [id]);
  }

  async fail(id: string, error: string, retryAt: number): Promise<void> {
    await this.#exec(
      `UPDATE ${this.#table}
          SET last_error = $1, available_at = $2, claimed_until = 0
        WHERE id = $3`,
      [error, retryAt, id],
    );
  }

  async listDead(limit: number): Promise<readonly OutboxMessage[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) return [];
    const rows = await this.#query(
      `SELECT id, topic, payload, created_at, available_at, attempts, max_attempts, last_error
         FROM ${this.#table}
        WHERE completed = FALSE AND attempts >= max_attempts
        ORDER BY created_at ASC
        LIMIT $1`,
      [limit],
    );
    return rows.map(rowToMessage);
  }

  async stats(now = this.#now()): Promise<OutboxStats> {
    const rows = await this.#query(
      `SELECT
         COUNT(*) FILTER (WHERE attempts < max_attempts) AS pending,
         COUNT(*) FILTER (WHERE attempts < max_attempts AND available_at <= $1 AND claimed_until <= $1) AS ready,
         COUNT(*) FILTER (WHERE attempts >= max_attempts) AS dead
       FROM ${this.#table}
      WHERE completed = FALSE`,
      [now],
    );
    const row = rows[0] ?? {};
    return {
      pending: Number(row.pending ?? 0),
      ready: Number(row.ready ?? 0),
      dead: Number(row.dead ?? 0),
    };
  }

  async #exec(sql: string, values: readonly unknown[] = []): Promise<void> {
    await this.#run(async (tx) => {
      await tx.$executeRawUnsafe(sql, ...values);
    });
  }

  async #query(sql: string, values: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
    return this.#run(async (tx) => tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...values));
  }

  async #run<T>(work: (tx: PrismaTransactionLike) => Promise<T>): Promise<T> {
    const runner = this.#runner;
    if ('$transaction' in runner) {
      return runner.$transaction(async (tx) => work(tx));
    }
    return work(runner);
  }
}

export async function createPrismaOutbox(
  prisma: PrismaClientLike,
  options: PrismaOutboxOptions = {},
): Promise<PrismaOutbox> {
  const outbox = new PrismaOutbox(prisma, options);
  await outbox.init();
  return outbox;
}

/**
 * Фабрика outbox для `PrismaUnitOfWork`: каждый вызов возвращает outbox,
 * который пишет в переданную транзакцию.
 */
export function prismaOutboxInTransaction(options: PrismaOutboxOptions = {}): PrismaScopedOutbox {
  return (tx) => new PrismaOutbox(tx, options);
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
