/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-conversion -- Синхронный адаптер возвращает Promise по async-контракту порта. */
export interface SessionRecord {
  readonly tokenHash: string;
  readonly id: string;
  readonly actorId: string;
  readonly csrfToken: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface SessionSummaryRecord {
  readonly id: string;
  readonly current?: boolean;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export type SessionLookupResult =
  | { readonly kind: 'valid'; readonly record: SessionRecord }
  | { readonly kind: 'expired' }
  | { readonly kind: 'missing' };

/**
 * Порт серверных сессий Admin. Время — миллисекунды epoch; cookie/CSRF
 * остаются снаружи, здесь только хранимые данные.
 */
export interface SessionStorePort {
  create(record: SessionRecord): Promise<void>;
  /** Просроченная сессия удаляется и возвращается как `expired`. */
  find(tokenHash: string, now?: number): Promise<SessionLookupResult>;
  delete(tokenHash: string): Promise<void>;
  deleteExpired(now?: number): Promise<number>;
  list(
    actorId?: string,
    currentSessionId?: string,
    now?: number,
  ): Promise<readonly SessionSummaryRecord[]>;
  /** Возвращает число удалённых; 0 — сессия не найдена/чужая. */
  revokeOne(sessionId: string, actorId?: string): Promise<number>;
  revokeAll(actorId: string): Promise<number>;
  /** Удаляет все сессии актора, кроме `keepSessionId`. */
  revokeOthers(actorId: string, keepSessionId?: string): Promise<number>;
}

export interface MemorySessionStoreOptions {
  readonly now?: () => number;
}

/** In-memory сессии для тестов и приложений без БД. */
export class MemorySessionStore implements SessionStorePort {
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #now: () => number;

  constructor(options: MemorySessionStoreOptions = {}) {
    this.#now = options.now ?? Date.now;
  }

  async create(record: SessionRecord): Promise<void> {
    this.#sessions.set(record.tokenHash, record);
  }

  async find(tokenHash: string, now = this.#now()): Promise<SessionLookupResult> {
    const record = this.#sessions.get(tokenHash);
    if (record === undefined) return { kind: 'missing' };
    if (record.expiresAt <= now) {
      this.#sessions.delete(tokenHash);
      return { kind: 'expired' };
    }
    return { kind: 'valid', record };
  }

  async delete(tokenHash: string): Promise<void> {
    this.#sessions.delete(tokenHash);
  }

  async deleteExpired(now = this.#now()): Promise<number> {
    let removed = 0;
    for (const [tokenHash, record] of this.#sessions) {
      if (record.expiresAt <= now) {
        this.#sessions.delete(tokenHash);
        removed += 1;
      }
    }
    return removed;
  }

  async list(
    actorId?: string,
    currentSessionId?: string,
    now = this.#now(),
  ): Promise<readonly SessionSummaryRecord[]> {
    return [...this.#sessions.values()]
      .filter((record) => record.expiresAt > now)
      .filter((record) => actorId === undefined || record.actorId === actorId)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((record) => ({
        id: record.id,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        ip: record.ip,
        userAgent: record.userAgent,
        ...(currentSessionId === undefined ? {} : { current: record.id === currentSessionId }),
      }));
  }

  async revokeOne(sessionId: string, actorId?: string): Promise<number> {
    for (const [tokenHash, record] of this.#sessions) {
      if (record.id !== sessionId) continue;
      if (actorId !== undefined && record.actorId !== actorId) continue;
      this.#sessions.delete(tokenHash);
      return 1;
    }
    return 0;
  }

  async revokeAll(actorId: string): Promise<number> {
    let removed = 0;
    for (const [tokenHash, record] of this.#sessions) {
      if (record.actorId !== actorId) continue;
      this.#sessions.delete(tokenHash);
      removed += 1;
    }
    return removed;
  }

  async revokeOthers(actorId: string, keepSessionId?: string): Promise<number> {
    let removed = 0;
    for (const [tokenHash, record] of this.#sessions) {
      if (record.actorId !== actorId) continue;
      if (keepSessionId !== undefined && record.id === keepSessionId) continue;
      this.#sessions.delete(tokenHash);
      removed += 1;
    }
    return removed;
  }
}
