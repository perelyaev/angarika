import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ADMIN_SESSION_COOKIE, AdminCommandError, type AdminSessionSummary } from '../index.js';
import { hashToken } from './tokens.js';
import type { MaybePromise } from './maybe-promise.js';

interface SessionRow {
  readonly id_hash: string;
  readonly id: string | null;
  readonly actor_id: string;
  readonly csrf_token: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

interface SessionSummaryRow {
  readonly id: string | null;
  readonly created_at: string;
  readonly expires_at: string;
  readonly ip: string | null;
  readonly user_agent: string | null;
}

export type SessionLookup =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' }
  | {
      readonly kind: 'valid';
      readonly actorId: string;
      readonly csrfToken: string;
      readonly expiresAt: string;
      readonly tokenHash: string;
      readonly sessionId: string;
    };

export interface AdminSessionStoreOptions {
  readonly db: DatabaseSync;
  readonly secureCookies: boolean;
  readonly sessionTtlMs: number;
  readonly now: () => Date;
}

export interface CreateSessionInput {
  readonly actorId: string;
  readonly nowMs: number;
  /** Токен прежней сессии запроса: ротация при входе удаляет её. */
  readonly priorTokenHash?: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface CreatedSession {
  readonly csrfToken: string;
  readonly expiresAt: string;
  readonly cookie: string;
}

/**
 * Сессии Admin: cookie-формат, хранение хеша токена, ротация и отзыв.
 *
 * CSV/CSRF-проверки остаются в `Admin`: здесь только SQL и политика сессии
 * (TTL, Secure, Max-Age), поэтому модуль не знает про HTTP-контекст.
 */
export class AdminSessionStore {
  readonly #db: DatabaseSync;
  readonly #secureCookies: boolean;
  readonly #sessionTtlMs: number;
  readonly #now: () => Date;
  readonly #stmtGet: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtInsert: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtDelete: ReturnType<DatabaseSync['prepare']>;
  readonly #stmtDeleteExpired: ReturnType<DatabaseSync['prepare']>;

  constructor(options: AdminSessionStoreOptions) {
    this.#db = options.db;
    this.#secureCookies = options.secureCookies;
    this.#sessionTtlMs = options.sessionTtlMs;
    this.#now = options.now;
    this.#stmtGet = this.#db.prepare(
      `SELECT id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent
       FROM _angarika_admin_sessions WHERE id_hash = ?`,
    );
    this.#stmtInsert = this.#db.prepare(
      `INSERT INTO _angarika_admin_sessions
        (id_hash, id, actor_id, csrf_token, created_at, expires_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#stmtDelete = this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE id_hash = ?');
    this.#stmtDeleteExpired = this.#db.prepare(
      'DELETE FROM _angarika_admin_sessions WHERE expires_at <= ?',
    );
  }

  /** Сессия из cookie запроса; истёкшие и битые строки удаляются сразу. */
  lookupFromCookieHeader(header: string | null): MaybePromise<SessionLookup> {
    const token = readCookie(header, ADMIN_SESSION_COOKIE);
    if (token === null) return { kind: 'none' };
    if (!/^[A-Za-z0-9_-]{20,200}$/u.test(token)) return { kind: 'invalid' };
    const tokenHash = hashToken(token);
    const row = this.#stmtGet.get(tokenHash) as SessionRow | undefined;
    if (row === undefined) return { kind: 'invalid' };
    if (typeof row.id !== 'string' || row.id === '') {
      // Строка без публичного id не должна приниматься: отозвать её нельзя.
      this.#stmtDelete.run(tokenHash);
      return { kind: 'invalid' };
    }
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= this.#now().getTime()) {
      this.#stmtDelete.run(tokenHash);
      return { kind: 'expired' };
    }
    return {
      kind: 'valid',
      actorId: row.actor_id,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      tokenHash,
      sessionId: row.id,
    };
  }

  /** Новая сессия: удаляет прежнюю сессию запроса и просроченные строки. */
  create(input: CreateSessionInput): MaybePromise<CreatedSession> {
    const now = new Date(input.nowMs);
    if (input.priorTokenHash !== undefined) this.#stmtDelete.run(input.priorTokenHash);
    this.#stmtDeleteExpired.run(now.toISOString());

    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const sessionId = randomBytes(16).toString('base64url');
    const expiresAt = new Date(input.nowMs + this.#sessionTtlMs).toISOString();
    this.#stmtInsert.run(
      hashToken(token),
      sessionId,
      input.actorId,
      csrfToken,
      now.toISOString(),
      expiresAt,
      input.ip,
      input.userAgent === null ? null : input.userAgent.slice(0, 200),
    );
    return { csrfToken, expiresAt, cookie: this.cookie(token) };
  }

  delete(tokenHash: string): MaybePromise<void> {
    this.#stmtDelete.run(tokenHash);
  }

  /** Активные сессии пользователя, новые первыми; `current` — сессия запроса. */
  list(
    actorId: string | undefined,
    currentSessionId?: string,
  ): MaybePromise<readonly AdminSessionSummary[]> {
    this.#stmtDeleteExpired.run(this.#now().toISOString());
    const rows = this.#db
      .prepare(
        `SELECT id, created_at, expires_at, ip, user_agent
           FROM _angarika_admin_sessions
          WHERE id IS NOT NULL AND (? IS NULL OR actor_id = ?)
          ORDER BY created_at DESC`,
      )
      .all(actorId ?? null, actorId ?? null) as unknown as readonly SessionSummaryRow[];
    return rows.flatMap((row) => {
      if (row.id === null) return [];
      return [
        {
          id: row.id,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          current: row.id === currentSessionId,
          ...(row.ip === null ? {} : { ip: row.ip }),
          ...(row.user_agent === null ? {} : { userAgent: row.user_agent }),
        },
      ];
    });
  }

  /** Отзыв по публичному id; `actorId` ограничивает отзыв своими сессиями. */
  revokeOne(sessionId: string, actorId?: string): MaybePromise<number> {
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/u.test(sessionId)) {
      throw new AdminCommandError('invalid_input', 'Некорректный id сессии');
    }
    const removed = Number(
      actorId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE id = ?').run(sessionId)
            .changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE id = ? AND actor_id = ?')
            .run(sessionId, actorId).changes,
    );
    if (removed === 0) {
      throw new AdminCommandError('not_found', 'Сессия не найдена или уже завершена');
    }
    return removed;
  }

  /** Завершает все сессии пользователя. */
  revokeAll(actorId: string): MaybePromise<number> {
    return Number(
      this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
        .changes,
    );
  }

  /**
   * Завершает сессии пользователя; текущую можно сохранить. Используется после
   * смены пароля/2FA: остальные устройства должны потерять доступ.
   */
  revokeOthers(actorId: string, sessionId?: string): MaybePromise<number> {
    return Number(
      sessionId === undefined
        ? this.#db.prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ?').run(actorId)
            .changes
        : this.#db
            .prepare('DELETE FROM _angarika_admin_sessions WHERE actor_id = ? AND id <> ?')
            .run(actorId, sessionId).changes,
    );
  }

  cookie(token: string): string {
    const maxAge = Math.max(1, Math.floor(this.#sessionTtlMs / 1000));
    return `${ADMIN_SESSION_COOKIE}=${token}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }

  clearCookie(): string {
    return `${ADMIN_SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict${
      this.#secureCookies ? '; Secure' : ''
    }`;
  }
}

function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return part.slice(index + 1).trim();
  }
  return null;
}
