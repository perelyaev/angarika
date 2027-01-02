import type {
  IdempotencyBegin,
  IdempotencyBeginInput,
  IdempotencyCompleteInput,
  IdempotencyRecord,
  IdempotencyStatus,
  IdempotencyStorePort,
  JsonValue,
} from '@angarika/db';
import type {
  PrismaClientLike,
  PrismaScopedIdempotency,
  PrismaTransactionLike,
} from './prisma-unit-of-work.js';

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export interface PrismaIdempotencyOptions {
  readonly table?: string;
  readonly now?: () => number;
}

/** Исполнитель SQL: клиент Prisma или открытая транзакция `tx`. */
type PrismaSqlRunner = PrismaClientLike | PrismaTransactionLike;

interface IdempotencyRow {
  readonly scope: string;
  readonly key: string;
  readonly request_hash: string;
  readonly status: IdempotencyStatus;
  readonly response: string | null;
  readonly created_at: string | number;
  readonly expires_at: string | number;
}

/**
 * Идемпотентность поверх Prisma: `INSERT ... ON CONFLICT DO NOTHING` и тот же
 * контракт, что у `PostgresIdempotencyStore`. Схема таблицы совпадает.
 */
export class PrismaIdempotencyStore implements IdempotencyStorePort {
  readonly #runner: PrismaSqlRunner;
  readonly #table: string;
  readonly #now: () => number;

  constructor(runner: PrismaSqlRunner, options: PrismaIdempotencyOptions = {}) {
    const table = options.table ?? 'angarika_idempotency';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError(
        'PrismaIdempotencyStore: table должен быть lower_snake_case идентификатором',
      );
    }
    this.#runner = runner;
    this.#table = table;
    this.#now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await this.#exec(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status       TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
        response     TEXT,
        created_at   BIGINT NOT NULL,
        expires_at   BIGINT NOT NULL,
        PRIMARY KEY (scope, key)
      );
    `);
    await this.#exec(`
      CREATE INDEX IF NOT EXISTS ${this.#table}_expires
        ON ${this.#table}(expires_at)
    `);
  }

  async begin(input: IdempotencyBeginInput): Promise<IdempotencyBegin> {
    const now = input.now ?? this.#now();
    await this.#exec(
      `DELETE FROM ${this.#table} WHERE scope = $1 AND key = $2 AND expires_at <= $3`,
      [input.scope, input.key, now],
    );
    const inserted = await this.#query(
      `INSERT INTO ${this.#table}
        (scope, key, request_hash, status, response, created_at, expires_at)
       VALUES ($1, $2, $3, 'in_progress', NULL, $4, $5)
       ON CONFLICT (scope, key) DO NOTHING
       RETURNING scope`,
      [input.scope, input.key, input.requestHash, now, input.expiresAt],
    );
    if (inserted.length > 0) return { kind: 'started' };

    const existing = await this.#getRow(input.scope, input.key);
    if (existing === undefined) return { kind: 'started' };
    if (existing.request_hash !== input.requestHash) return { kind: 'conflict' };
    if (existing.status === 'completed') {
      return {
        kind: 'replay',
        response: existing.response === null ? null : (JSON.parse(existing.response) as JsonValue),
      };
    }
    if (existing.status === 'in_progress') return { kind: 'in_progress' };

    await this.#exec(`DELETE FROM ${this.#table} WHERE scope = $1 AND key = $2`, [
      input.scope,
      input.key,
    ]);
    return this.begin(input);
  }

  async complete(input: IdempotencyCompleteInput): Promise<void> {
    await this.#exec(
      `UPDATE ${this.#table}
          SET status = 'completed', response = $1
        WHERE scope = $2 AND key = $3`,
      [JSON.stringify(input.response), input.scope, input.key],
    );
  }

  async fail(scope: string, key: string): Promise<void> {
    await this.#exec(`UPDATE ${this.#table} SET status = 'failed' WHERE scope = $1 AND key = $2`, [
      scope,
      key,
    ]);
  }

  async get(scope: string, key: string): Promise<IdempotencyRecord | undefined> {
    const row = await this.#getRow(scope, key);
    if (row === undefined) return undefined;
    return {
      scope: row.scope,
      key: row.key,
      requestHash: row.request_hash,
      status: row.status,
      response: row.response === null ? null : (JSON.parse(row.response) as JsonValue),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async prune(now = this.#now()): Promise<number> {
    const rows = await this.#query(
      `DELETE FROM ${this.#table} WHERE expires_at <= $1 RETURNING scope`,
      [now],
    );
    return rows.length;
  }

  async #getRow(scope: string, key: string): Promise<IdempotencyRow | undefined> {
    const rows = await this.#query(
      `SELECT scope, key, request_hash, status, response, created_at, expires_at
         FROM ${this.#table} WHERE scope = $1 AND key = $2`,
      [scope, key],
    );
    return rows[0] as IdempotencyRow | undefined;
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

export async function createPrismaIdempotencyStore(
  prisma: PrismaClientLike,
  options: PrismaIdempotencyOptions = {},
): Promise<PrismaIdempotencyStore> {
  const store = new PrismaIdempotencyStore(prisma, options);
  await store.init();
  return store;
}

/**
 * Фабрика idempotency для `PrismaUnitOfWork`: каждый вызов возвращает
 * хранилище, которое пишет в переданную транзакцию.
 */
export function prismaIdempotencyInTransaction(
  options: PrismaIdempotencyOptions = {},
): PrismaScopedIdempotency {
  return (tx) => new PrismaIdempotencyStore(tx, options);
}
