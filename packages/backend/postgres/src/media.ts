import type { MediaQuery, MediaRecord, MediaStorePort } from '@angarika/db';
import type { PostgresQueryable } from './storage.js';

export interface PostgresMediaStoreOptions {
  readonly table?: string;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/u;

export class PostgresMediaStore implements MediaStorePort {
  readonly #pool: PostgresQueryable;
  readonly #table: string;

  constructor(pool: PostgresQueryable, options: PostgresMediaStoreOptions = {}) {
    const table = options.table ?? 'angarika_media_store';
    if (!TABLE_NAME.test(table)) {
      throw new RangeError('PostgresMediaStore: table должен быть lower_snake_case');
    }
    this.#pool = pool;
    this.#table = table;
  }

  async init(): Promise<void> {
    await this.#pool.query(`
      CREATE TABLE IF NOT EXISTS ${this.#table} (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size         BIGINT NOT NULL,
        url          TEXT NOT NULL,
        created_at   BIGINT NOT NULL,
        created_by   TEXT NOT NULL
      )
    `);
    await this.#pool.query(
      `CREATE INDEX IF NOT EXISTS ${this.#table}_created ON ${this.#table}(created_at)`,
    );
  }

  async list(query: MediaQuery = {}): Promise<readonly MediaRecord[]> {
    const result = await this.#pool.query(
      `SELECT * FROM ${this.#table} ORDER BY created_at DESC LIMIT $1`,
      [clamp(query.limit)],
    );
    return result.rows.map(rowToMedia);
  }

  async get(id: string): Promise<MediaRecord | undefined> {
    const result = await this.#pool.query(`SELECT * FROM ${this.#table} WHERE id = $1`, [id]);
    return result.rows[0] === undefined ? undefined : rowToMedia(result.rows[0]);
  }

  async insert(record: MediaRecord): Promise<void> {
    await this.#pool.query(
      `INSERT INTO ${this.#table}
        (id, name, content_type, size, url, created_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.id,
        record.name,
        record.contentType,
        record.size,
        record.url,
        record.createdAt,
        record.createdBy,
      ],
    );
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.#pool.query(`DELETE FROM ${this.#table} WHERE id = $1 RETURNING id`, [
      id,
    ]);
    return result.rows.length === 1;
  }
}

export async function createPostgresMediaStore(
  pool: PostgresQueryable,
  options: PostgresMediaStoreOptions = {},
): Promise<PostgresMediaStore> {
  const store = new PostgresMediaStore(pool, options);
  await store.init();
  return store;
}

function rowToMedia(row: Record<string, unknown>): MediaRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    contentType: String(row.content_type),
    size: Number(row.size),
    url: String(row.url),
    createdAt: Number(row.created_at),
    createdBy: String(row.created_by),
  };
}

function clamp(limit: number | undefined): number {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) return 50;
  return Math.min(limit, 200);
}
