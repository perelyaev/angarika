/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
import type { DatabaseSync } from 'node:sqlite';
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

export interface SqliteAuditStoreOptions {
  readonly db: DatabaseSync;
  readonly table?: string;
  readonly now?: () => number;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;
const DEFAULT_LIMIT = 50;

export class SqliteAuditStore implements AuditStorePort {
  readonly #db: DatabaseSync;
  readonly #table: string;
  readonly #now: () => number;

  constructor(options: SqliteAuditStoreOptions) {
    const table = options.table ?? 'angarika_audit_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('SqliteAuditStore: table должен быть lower_snake_case');
    }
    this.#db = options.db;
    this.#table = table;
    this.#now = options.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        at                INTEGER NOT NULL,
        actor_id          TEXT NOT NULL,
        actor_username    TEXT,
        command_id        TEXT NOT NULL,
        request_id        TEXT NOT NULL,
        result            TEXT NOT NULL CHECK (result IN ('ok', 'error')),
        error_code        TEXT,
        details_json      TEXT
      );
      CREATE INDEX IF NOT EXISTS ${table}_at ON ${table}(at);
      CREATE INDEX IF NOT EXISTS ${table}_command ON ${table}(command_id);
    `);
  }

  async append(input: AuditEventInput): Promise<AuditEvent> {
    const result = this.#db
      .prepare(
        `INSERT INTO ${this.#table}
          (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.at,
        input.actorId,
        input.actorUsername ?? null,
        input.commandId,
        input.requestId,
        input.result,
        input.errorCode ?? null,
        input.details === undefined ? null : JSON.stringify(input.details),
      );
    return { ...input, id: Number(result.lastInsertRowid) };
  }

  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const limit = clamp(query.limit, DEFAULT_LIMIT, 200);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.before !== undefined) {
      where.push('id < ?');
      params.push(query.before);
    }
    if (query.result !== undefined) {
      where.push('result = ?');
      params.push(query.result);
    }
    if (query.commandId !== undefined) {
      where.push('command_id = ?');
      params.push(query.commandId);
    }
    if (query.actorUsername !== undefined) {
      where.push('actor_username = ?');
      params.push(query.actorUsername);
    }
    const rows = this.#db
      .prepare(
        `SELECT * FROM ${this.#table}
          ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
          ORDER BY id DESC LIMIT ?`,
      )
      .all(...params, limit + 1) as unknown as readonly AuditRow[];
    const items = rows.slice(0, limit).map(rowToEvent);
    const last = items[items.length - 1];
    return {
      items,
      ...(rows.length > limit && last !== undefined ? { nextCursor: last.id } : {}),
    };
  }

  async export(query: AuditExportQuery = {}): Promise<readonly AuditEvent[]> {
    const limit = clamp(query.limit, 5_000, 5_000);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.since !== undefined) {
      where.push('at >= ?');
      params.push(query.since);
    }
    if (query.until !== undefined) {
      where.push('at <= ?');
      params.push(query.until);
    }
    if (query.commandId !== undefined) {
      where.push('command_id = ?');
      params.push(query.commandId);
    }
    if (query.result !== undefined) {
      where.push('result = ?');
      params.push(query.result);
    }
    const rows = this.#db
      .prepare(
        `SELECT * FROM ${this.#table}
          ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
          ORDER BY id ASC LIMIT ?`,
      )
      .all(...params, limit) as unknown as readonly AuditRow[];
    return rows.map(rowToEvent);
  }

  async prune(options: AuditPruneOptions = {}): Promise<number> {
    let removed = 0;
    if (options.olderThanDays !== undefined && options.olderThanDays > 0) {
      const cutoff = this.#now() - options.olderThanDays * 24 * 60 * 60 * 1000;
      removed += Number(
        this.#db.prepare(`DELETE FROM ${this.#table} WHERE at < ?`).run(cutoff).changes,
      );
    }
    if (options.maxRows !== undefined && options.maxRows > 0) {
      removed += Number(
        this.#db
          .prepare(
            `DELETE FROM ${this.#table}
              WHERE id < (
                SELECT COALESCE(MIN(id), 0)
                  FROM (SELECT id FROM ${this.#table} ORDER BY id DESC LIMIT ?)
              )`,
          )
          .run(options.maxRows).changes,
      );
    }
    return removed;
  }
}

export function createSqliteAuditStore(options: SqliteAuditStoreOptions): SqliteAuditStore {
  return new SqliteAuditStore(options);
}

interface AuditRow {
  readonly id: number;
  readonly at: number;
  readonly actor_id: string;
  readonly actor_username: string | null;
  readonly command_id: string;
  readonly request_id: string;
  readonly result: 'ok' | 'error';
  readonly error_code: string | null;
  readonly details_json: string | null;
}

function rowToEvent(row: AuditRow): AuditEvent {
  return {
    id: Number(row.id),
    at: Number(row.at),
    actorId: row.actor_id,
    ...(row.actor_username === null ? {} : { actorUsername: row.actor_username }),
    commandId: row.command_id,
    requestId: row.request_id,
    result: row.result,
    ...(row.error_code === null ? {} : { errorCode: row.error_code }),
    ...(row.details_json === null ? {} : { details: JSON.parse(row.details_json) as JsonValue }),
  };
}

function clamp(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}
