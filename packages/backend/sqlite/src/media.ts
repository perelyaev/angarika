/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
import type { DatabaseSync } from 'node:sqlite';
import type { MediaQuery, MediaRecord, MediaStorePort } from '@angarika/db';

export interface SqliteMediaStoreOptions {
  readonly db: DatabaseSync;
  readonly table?: string;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class SqliteMediaStore implements MediaStorePort {
  readonly #db: DatabaseSync;
  readonly #table: string;

  constructor(options: SqliteMediaStoreOptions) {
    const table = options.table ?? 'angarika_media_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('SqliteMediaStore: table должен быть lower_snake_case');
    }
    this.#db = options.db;
    this.#table = table;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size         INTEGER NOT NULL,
        url          TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        created_by   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ${table}_created ON ${table}(created_at);
    `);
  }

  async list(query: MediaQuery = {}): Promise<readonly MediaRecord[]> {
    const limit = clamp(query.limit);
    const rows = this.#db
      .prepare(`SELECT * FROM ${this.#table} ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as unknown as readonly MediaRow[];
    return rows.map(rowToMedia);
  }

  async get(id: string): Promise<MediaRecord | undefined> {
    const row = this.#db.prepare(`SELECT * FROM ${this.#table} WHERE id = ?`).get(id) as
      MediaRow | undefined;
    return row === undefined ? undefined : rowToMedia(row);
  }

  async insert(record: MediaRecord): Promise<void> {
    this.#db
      .prepare(
        `INSERT INTO ${this.#table}
          (id, name, content_type, size, url, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.name,
        record.contentType,
        record.size,
        record.url,
        record.createdAt,
        record.createdBy,
      );
  }

  async delete(id: string): Promise<boolean> {
    return this.#db.prepare(`DELETE FROM ${this.#table} WHERE id = ?`).run(id).changes === 1;
  }
}

export function createSqliteMediaStore(options: SqliteMediaStoreOptions): SqliteMediaStore {
  return new SqliteMediaStore(options);
}

interface MediaRow {
  readonly id: string;
  readonly name: string;
  readonly content_type: string;
  readonly size: number;
  readonly url: string;
  readonly created_at: number;
  readonly created_by: string;
}

function rowToMedia(row: MediaRow): MediaRecord {
  return {
    id: row.id,
    name: row.name,
    contentType: row.content_type,
    size: Number(row.size),
    url: row.url,
    createdAt: Number(row.created_at),
    createdBy: row.created_by,
  };
}

function clamp(limit: number | undefined): number {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) return 50;
  return Math.min(limit, 200);
}
