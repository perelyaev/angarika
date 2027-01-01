/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
import type { JsonValue } from '../outbox/outbox.js';

export interface AuditEventInput {
  readonly at: number;
  readonly actorId: string;
  readonly actorUsername?: string;
  readonly commandId: string;
  readonly requestId: string;
  readonly result: 'ok' | 'error';
  readonly errorCode?: string;
  readonly details?: JsonValue;
}

export interface AuditEvent extends AuditEventInput {
  readonly id: number;
}

export interface AuditQuery {
  readonly limit?: number;
  readonly before?: number;
  readonly result?: 'ok' | 'error';
  readonly commandId?: string;
  readonly actorUsername?: string;
}

export interface AuditPage {
  readonly items: readonly AuditEvent[];
  readonly nextCursor?: number;
}

export interface AuditExportQuery {
  readonly since?: number;
  readonly until?: number;
  readonly commandId?: string;
  readonly result?: 'ok' | 'error';
  readonly limit?: number;
}

export interface AuditPruneOptions {
  readonly olderThanDays?: number;
  readonly maxRows?: number;
}

/** Порт журнала аудита: запись, cursor-пагинация, выгрузка и retention. */
export interface AuditStorePort {
  append(input: AuditEventInput): Promise<AuditEvent>;
  /** Новые первыми; `nextCursor` — id для следующей страницы. */
  list(query?: AuditQuery): Promise<AuditPage>;
  /** Старые первыми, без пагинации. */
  export(query?: AuditExportQuery): Promise<readonly AuditEvent[]>;
  prune(options?: AuditPruneOptions): Promise<number>;
}

export interface MemoryAuditStoreOptions {
  readonly now?: () => number;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** In-memory аудит для тестов и приложений без БД. */
export class MemoryAuditStore implements AuditStorePort {
  readonly #events: AuditEvent[] = [];
  readonly #now: () => number;
  #nextId = 1;

  constructor(options: MemoryAuditStoreOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  async append(input: AuditEventInput): Promise<AuditEvent> {
    const event: AuditEvent = { ...input, id: this.#nextId };
    this.#nextId += 1;
    this.#events.push(event);
    return event;
  }

  async list(query: AuditQuery = {}): Promise<AuditPage> {
    const limit = clampLimit(query.limit, DEFAULT_LIMIT);
    const filtered = this.#events
      .filter((event) => (query.before === undefined ? true : event.id < query.before))
      .filter((event) => (query.result === undefined ? true : event.result === query.result))
      .filter((event) =>
        query.commandId === undefined ? true : event.commandId === query.commandId,
      )
      .filter((event) =>
        query.actorUsername === undefined ? true : event.actorUsername === query.actorUsername,
      )
      .sort((left, right) => right.id - left.id);
    const items = filtered.slice(0, limit);
    const nextCursor = filtered.length > limit ? items[items.length - 1]?.id : undefined;
    return {
      items,
      ...(nextCursor === undefined ? {} : { nextCursor }),
    };
  }

  async export(query: AuditExportQuery = {}): Promise<readonly AuditEvent[]> {
    const limit = clampLimit(query.limit, 5_000, 5_000);
    return this.#events
      .filter((event) => (query.since === undefined ? true : event.at >= query.since))
      .filter((event) => (query.until === undefined ? true : event.at <= query.until))
      .filter((event) =>
        query.commandId === undefined ? true : event.commandId === query.commandId,
      )
      .filter((event) => (query.result === undefined ? true : event.result === query.result))
      .sort((left, right) => left.id - right.id)
      .slice(0, limit);
  }

  async prune(options: AuditPruneOptions = {}): Promise<number> {
    let removed = 0;
    if (options.olderThanDays !== undefined && options.olderThanDays > 0) {
      const cutoff = this.#now() - options.olderThanDays * 24 * 60 * 60 * 1000;
      for (let index = this.#events.length - 1; index >= 0; index -= 1) {
        const event = this.#events[index];
        if (event !== undefined && event.at < cutoff) {
          this.#events.splice(index, 1);
          removed += 1;
        }
      }
    }
    if (options.maxRows !== undefined && options.maxRows > 0) {
      const excess = this.#events.length - options.maxRows;
      if (excess > 0) {
        this.#events.sort((left, right) => left.id - right.id);
        this.#events.splice(0, excess);
        removed += excess;
      }
    }
    return removed;
  }
}

function clampLimit(value: number | undefined, fallback: number, max = MAX_LIMIT): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}
