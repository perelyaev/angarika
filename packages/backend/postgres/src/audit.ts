/* eslint-disable @typescript-eslint/restrict-template-expressions -- Номер плейсхолдера строится из длины массива параметров. */
import type {
  AuditEvent,
  AuditEventInput,
  AuditExportQuery,
  AuditPage,
  AuditPruneOptions,
  AuditQuery,
  AuditStorePort,
  JsonValue,
} from '@angarika/db';
import type { PostgresQueryable } from './storage.js';
import { pgNumber, pgRequiredString, pgString } from './pg-values.js';

export interface PostgresAuditStoreOptions {
  readonly table?: string;
  readonly now?: () => number;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;
const DEFAULT_LIMIT = 50;

export class PostgresAuditStore implements AuditStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;
  readonly #now: () => number;

  constructor(pool: PostgresQueryable, options: PostgresAuditStoreOptions = {}) {
    const table = options.table ?? 'angarika_audit_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PostgresAuditStore: table должен быть lower_snake_case');
    }
    this.#pool = pool;
    this.#table = table;
    this.#now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        id             BIGSERIAL PRIMARY KEY,
        at             BIGINT NOT NULL,
        actor_id       TEXT NOT NULL,
        actor_username TEXT,
        command_id     TEXT NOT NULL,
        request_id     TEXT NOT NULL,
        result         TEXT NOT NULL CHECK (result IN ('ok', 'error')),
        error_code     TEXT,
        details_json   TEXT
      )
    `);
    await this.#pool.query(`CREATE INDEX IF NOT EXISTS ${this.#table}_at ON ${this.#table}(at)`);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.#table}_command ON ${this.#table}(command_id)`,
    );
  }

  async append(input: AuditEventInput): Promise<AuditEvent> {
    const result = await this.#pool.query(
      `INSERT INTO ${this.#table}
        (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        input.at,
        input.actorId,
        input.actorUsername ?? null,
        input.commandId,
        input.requestId,
        input.result,
        input.errorCode ?? null,
        input.details === undefined ? null : JSON.stringify(input.details),
      ],
    );
    return { ...input, id: Number(result.rows[0]?.id) };
  }

  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const limit = clamp(query.limit, DEFAULT_LIMIT, 200);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.before !== undefined) {
      params.push(query.before);
      where.push(`id < $${params.length}`);
    }
    if (query.result !== undefined) {
      params.push(query.result);
      where.push(`result = $${params.length}`);
    }
    if (query.commandId !== undefined) {
      params.push(query.commandId);
      where.push(`command_id = $${params.length}`);
    }
    if (query.actorUsername !== undefined) {
      params.push(query.actorUsername);
      where.push(`actor_username = $${params.length}`);
    }
    params.push(limit + 1);
    const result = await this.#pool.query(
      `SELECT * FROM ${this.#table}
        ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
        ORDER BY id DESC LIMIT $${params.length}`,
      params,
    );
    const items = result.rows.slice(0, limit).map(rowToEvent);
    const last = items[items.length - 1];
    return {
      items,
      ...(result.rows.length > limit && last !== undefined ? { nextCursor: last.id } : {}),
    };
  }

  async export(query: AuditExportQuery = {}): Promise<readonly AuditEvent[]> {
    const limit = clamp(query.limit, 5_000, 5_000);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.since !== undefined) {
      params.push(query.since);
      where.push(`at >= $${params.length}`);
    }
    if (query.until !== undefined) {
      params.push(query.until);
      where.push(`at <= $${params.length}`);
    }
    if (query.commandId !== undefined) {
      params.push(query.commandId);
      where.push(`command_id = $${params.length}`);
    }
    if (query.result !== undefined) {
      params.push(query.result);
      where.push(`result = $${params.length}`);
    }
    params.push(limit);
    const result = await this.#pool.query(
      `SELECT * FROM ${this.#table}
        ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
        ORDER BY id ASC LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(rowToEvent);
  }

  async prune(options: AuditPruneOptions = {}): Promise<number> {
    let removed = 0;
    if (options.olderThanDays !== undefined && options.olderThanDays > 0) {
      const cutoff = this.#now() - options.olderThanDays * 24 * 60 * 60 * 1000;
      const result = await this.#pool.query(
        `DELETE FROM ${this.#table} WHERE at < $1 RETURNING id`,
        [cutoff],
      );
      removed += result.rows.length;
    }
    if (options.maxRows !== undefined && options.maxRows > 0) {
      const result = await this.#pool.query(
        `DELETE FROM ${this.#table}
          WHERE id < (
            SELECT COALESCE(MIN(id), 0)
              FROM (SELECT id FROM ${this.#table} ORDER BY id DESC LIMIT $1) AS keep
          )
          RETURNING id`,
        [options.maxRows],
      );
      removed += result.rows.length;
    }
    return removed;
  }
}

export async function createPostgresAuditStore(
  pool: PostgresQueryable,
  options: PostgresAuditStoreOptions = {},
): Promise<PostgresAuditStore> {
  const store = new PostgresAuditStore(pool, options);
  await store.init();
  return store;
}

function rowToEvent(row: Record<string, unknown>): AuditEvent {
  const actorUsername = pgString(row.actor_username);
  const errorCode = pgString(row.error_code);
  const detailsJson = pgString(row.details_json);
  return {
    id: pgNumber(row.id),
    at: pgNumber(row.at),
    actorId: pgRequiredString(row.actor_id),
    ...(actorUsername === null ? {} : { actorUsername }),
    commandId: pgRequiredString(row.command_id),
    requestId: pgRequiredString(row.request_id),
    result: row.result === 'error' ? 'error' : 'ok',
    ...(errorCode === null ? {} : { errorCode }),
    ...(detailsJson === null ? {} : { details: JSON.parse(detailsJson) as JsonValue }),
  };
}

function clamp(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}
