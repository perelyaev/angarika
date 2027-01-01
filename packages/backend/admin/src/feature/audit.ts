import type { DatabaseSync } from 'node:sqlite';
import {
  isAdminErrorCode,
  type AdminAuditDetails,
  type AdminAuditEvent,
  type AdminAuditPage,
} from '../index.js';
import type { AdminAuditRetentionOptions } from './admin.js';
import { isPlainRecord } from './records.js';
import type { MaybePromise } from './maybe-promise.js';

/** Каждый N-й аудит-писец запускает очистку по retention. */
const AUDIT_PRUNE_EVERY = 50;

interface AuditRow {
  readonly id: number;
  readonly at: string;
  readonly actor_id: string;
  readonly actor_username: string | null;
  readonly command_id: string;
  readonly request_id: string;
  readonly result: string;
  readonly error_code: string | null;
  readonly details_json: string | null;
}

export interface AdminAuditStoreOptions {
  readonly db: DatabaseSync;
  /** Пределы хранения из настроек admin; без них очистка только по запросу. */
  readonly retention?: AdminAuditRetentionOptions;
  readonly now: () => Date;
}

export interface AdminAuditAppendInput {
  readonly at: Date;
  readonly actorId: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly details?: AdminAuditDetails;
}

/**
 * Журнал аудита: запись, чтение с cursor-пагинацией, выгрузка и retention.
 *
 * SQL живёт здесь, а не в `Admin`: фасад только решает, что и когда писать.
 * Логин актора фиксируется в строке, поэтому журнал читается и после
 * удаления учётки.
 */
export class AdminAuditStore {
  readonly #db: DatabaseSync;
  readonly #retention: AdminAuditRetentionOptions | undefined;
  readonly #now: () => Date;
  readonly #insert: ReturnType<DatabaseSync['prepare']>;
  #writes = 0;

  constructor(options: AdminAuditStoreOptions) {
    this.#db = options.db;
    this.#retention = options.retention;
    this.#now = options.now;
    this.#insert = this.#db.prepare(
      `INSERT INTO _angarika_admin_audit
        (at, actor_id, actor_username, command_id, request_id, result, error_code, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
  }

  /** Пишет событие; сбой фоновой очистки не отменяет уже записанное. */
  append(input: AdminAuditAppendInput): MaybePromise<void> {
    const detailsJson =
      input.details === undefined
        ? null
        : ((JSON.stringify(input.details) as string | undefined) ?? null);
    this.#insert.run(
      input.at.toISOString(),
      input.actorId,
      this.#actorUsername(input.actorId),
      input.commandId,
      input.requestId,
      input.result,
      input.errorCode ?? null,
      detailsJson,
    );
    if (this.#retention === undefined) return;
    this.#writes += 1;
    if (this.#writes % AUDIT_PRUNE_EVERY !== 0) return;
    try {
      this.#pruneNow();
    } catch {
      // Сбой фоновой очистки не должен отменять уже записанное событие.
    }
  }

  /**
   * Удаляет старые записи аудита: по возрасту и/или оставляя N последних.
   * Без аргументов применяет retention из настроек.
   */
  prune(
    options: { readonly olderThanDays?: number; readonly maxRows?: number } = {},
  ): MaybePromise<number> {
    return this.#pruneNow(options);
  }

  #pruneNow(options: { readonly olderThanDays?: number; readonly maxRows?: number } = {}): number {
    const olderThanDays = options.olderThanDays ?? this.#retention?.maxAgeDays;
    const maxRows = options.maxRows ?? this.#retention?.maxRows;
    if (
      olderThanDays !== undefined &&
      (!Number.isSafeInteger(olderThanDays) || olderThanDays < 0)
    ) {
      throw new RangeError('Admin: olderThanDays должен быть целым ≥ 0');
    }
    if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 0)) {
      throw new RangeError('Admin: maxRows должен быть целым ≥ 0');
    }

    let removed = 0;
    if (olderThanDays !== undefined && olderThanDays > 0) {
      const cutoff = new Date(
        this.#now().getTime() - olderThanDays * 24 * 60 * 60 * 1000,
      ).toISOString();
      removed += Number(
        this.#db.prepare('DELETE FROM _angarika_admin_audit WHERE at < ?').run(cutoff).changes,
      );
    }
    if (maxRows !== undefined && maxRows > 0) {
      removed += Number(
        this.#db
          .prepare(
            `DELETE FROM _angarika_admin_audit
              WHERE id < (
                SELECT COALESCE(MIN(id), 0)
                  FROM (SELECT id FROM _angarika_admin_audit ORDER BY id DESC LIMIT ?)
              )`,
          )
          .run(maxRows).changes,
      );
    }
    return removed;
  }

  /** Последние записи, новые первыми; фильтры и cursor применяются в SQL. */
  list(
    options: {
      readonly limit?: number;
      readonly before?: number;
      readonly result?: 'ok' | 'error';
      readonly commandId?: string;
      readonly actorUsername?: string;
    } = {},
  ): MaybePromise<AdminAuditPage> {
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Admin: limit аудита должен быть целым от 1 до 100');
    }
    const before = options.before;
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) {
      throw new RangeError('Admin: before должен быть положительным целым id');
    }
    const resultOption: string | undefined = options.result;
    if (resultOption !== undefined && resultOption !== 'ok' && resultOption !== 'error') {
      throw new RangeError('Admin: result аудита должен быть ok или error');
    }
    if (
      options.commandId !== undefined &&
      (typeof options.commandId !== 'string' || options.commandId.trim() === '')
    ) {
      throw new RangeError('Admin: commandId аудита должен быть непустой строкой');
    }
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (before !== undefined) {
      where.push('id < ?');
      values.push(before);
    }
    if (options.result !== undefined) {
      where.push('result = ?');
      values.push(options.result);
    }
    if (options.commandId !== undefined) {
      where.push('command_id = ?');
      values.push(options.commandId);
    }
    if (options.actorUsername !== undefined) {
      where.push('actor_username = ?');
      values.push(options.actorUsername);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, actor_username, command_id, request_id, result, error_code, details_json
           FROM _angarika_admin_audit
           ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
           ORDER BY id DESC LIMIT ?`,
      )
      .all(...values, limit + 1) as unknown as readonly AuditRow[];
    const page = rows.slice(0, limit).map((row) => mapAuditRow(row));
    const last = page[page.length - 1];
    if (rows.length > limit && last !== undefined) {
      return { items: page, nextCursor: last.id };
    }
    return { items: page };
  }

  /** Выгрузка по фильтрам, по возрастанию id; лимит до 5000 записей. */
  export(
    options: {
      readonly since?: string;
      readonly until?: string;
      readonly commandId?: string;
      readonly result?: 'ok' | 'error';
      readonly actorUsername?: string;
      readonly limit?: number;
    } = {},
  ): MaybePromise<readonly AdminAuditEvent[]> {
    const limit = options.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      throw new RangeError('Admin: limit выгрузки должен быть целым от 1 до 5000');
    }
    const where: string[] = [];
    const values: (string | number)[] = [];
    for (const [name, value] of [
      ['at >= ?', options.since],
      ['at <= ?', options.until],
      ['command_id = ?', options.commandId],
      ['result = ?', options.result],
      ['actor_username = ?', options.actorUsername],
    ] as const) {
      if (value === undefined) continue;
      where.push(name);
      values.push(value);
    }
    const rows = this.#db
      .prepare(
        `SELECT id, at, actor_id, actor_username, command_id, request_id, result, error_code, details_json
           FROM _angarika_admin_audit
           ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
           ORDER BY id ASC LIMIT ?`,
      )
      .all(...values, limit) as unknown as readonly AuditRow[];
    return rows.map((row) => mapAuditRow(row));
  }

  /** Логин для журнала: id остаётся, даже если учётку потом удалят. */
  #actorUsername(actorId: string): string | null {
    if (actorId === '' || actorId === 'anonymous') return null;
    try {
      const row = this.#db
        .prepare('SELECT username FROM _angarika_admin_users WHERE id = ?')
        .get(actorId) as { readonly username?: string } | undefined;
      return row?.username ?? null;
    } catch {
      return null;
    }
  }
}

function mapAuditRow(row: AuditRow): AdminAuditEvent {
  let details: AdminAuditDetails | undefined;
  if (row.details_json !== null) {
    try {
      const parsed: unknown = JSON.parse(row.details_json);
      if (isPlainRecord(parsed)) details = parsed as AdminAuditDetails;
    } catch {
      // Повреждённые метаданные не должны ломать чтение остального журнала.
    }
  }
  return {
    id: row.id,
    at: row.at,
    actorId: row.actor_id,
    ...(row.actor_username === null ? {} : { actorUsername: row.actor_username }),
    commandId: row.command_id,
    requestId: row.request_id,
    result: row.result === 'ok' ? 'ok' : 'error',
    ...(row.error_code !== null && isAdminErrorCode(row.error_code)
      ? { errorCode: row.error_code }
      : {}),
    ...(details === undefined ? {} : { details }),
  };
}
