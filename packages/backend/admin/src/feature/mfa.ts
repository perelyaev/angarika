import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashRecoveryCode } from './totp.js';
import { hashToken } from './tokens.js';
import type { MaybePromise } from './maybe-promise.js';

/** Время на ввод кода второго фактора после пароля. */
export const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Попыток на один challenge: дальше он гасится, нужен новый вход. */
export const MFA_MAX_ATTEMPTS = 5;

export interface MfaChallengeRow {
  readonly token_hash: string;
  readonly actor_id: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly attempts: number;
}

export interface CreatedMfaChallenge {
  readonly token: string;
  readonly expiresAt: string;
}

export interface AdminMfaStoreOptions {
  readonly db: DatabaseSync;
  readonly now: () => Date;
}

/**
 * Состояние второго фактора на проводе: challenge'и, защита от replay TOTP
 * и резервные коды.
 *
 * Проверка самого кода (TOTP/резервный) остаётся в `Admin`: здесь только
 * хранилище и атомарные операции, чтобы гонки решались в SQL, а не в коде
 * обработчика.
 */
export class AdminMfaStore {
  readonly #db: DatabaseSync;
  readonly #now: () => Date;
  readonly #find: ReturnType<DatabaseSync['prepare']>;
  readonly #insert: ReturnType<DatabaseSync['prepare']>;
  readonly #deleteByHash: ReturnType<DatabaseSync['prepare']>;
  readonly #deleteExpired: ReturnType<DatabaseSync['prepare']>;
  readonly #incrementAttempts: ReturnType<DatabaseSync['prepare']>;
  readonly #deleteForActor: ReturnType<DatabaseSync['prepare']>;

  constructor(options: AdminMfaStoreOptions) {
    this.#db = options.db;
    this.#now = options.now;
    this.#find = this.#db.prepare(
      'SELECT token_hash, actor_id, created_at, expires_at, attempts FROM _angarika_admin_mfa_challenges WHERE token_hash = ?',
    );
    this.#insert = this.#db.prepare(
      `INSERT INTO _angarika_admin_mfa_challenges
        (token_hash, actor_id, created_at, expires_at, attempts)
       VALUES (?, ?, ?, ?, 0)`,
    );
    this.#deleteByHash = this.#db.prepare(
      'DELETE FROM _angarika_admin_mfa_challenges WHERE token_hash = ?',
    );
    this.#deleteExpired = this.#db.prepare(
      'DELETE FROM _angarika_admin_mfa_challenges WHERE expires_at <= ?',
    );
    this.#incrementAttempts = this.#db.prepare(
      'UPDATE _angarika_admin_mfa_challenges SET attempts = attempts + 1 WHERE token_hash = ?',
    );
    this.#deleteForActor = this.#db.prepare(
      'DELETE FROM _angarika_admin_mfa_challenges WHERE actor_id = ?',
    );
  }

  /** Новый challenge: просроченные строки удаляются, токен живёт только в cookie-обмене. */
  create(
    actorId: string,
    nowMs: number = this.#now().getTime(),
  ): MaybePromise<CreatedMfaChallenge> {
    const token = randomBytes(32).toString('base64url');
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + MFA_CHALLENGE_TTL_MS).toISOString();
    this.#deleteExpired.run(createdAt);
    this.#insert.run(hashToken(token), actorId, createdAt, expiresAt);
    return { token, expiresAt };
  }

  find(tokenHash: string): MaybePromise<MfaChallengeRow | undefined> {
    return this.#find.get(tokenHash) as MfaChallengeRow | undefined;
  }

  incrementAttempts(tokenHash: string): MaybePromise<void> {
    this.#incrementAttempts.run(tokenHash);
  }

  delete(tokenHash: string): MaybePromise<void> {
    this.#deleteByHash.run(tokenHash);
  }

  deleteForActor(actorId: string): MaybePromise<number> {
    return Number(this.#deleteForActor.run(actorId).changes);
  }

  /** Начало подключения: секрет сохранён, но вход ещё без второго фактора. */
  setPendingSecret(userId: string, storedSecret: string): MaybePromise<void> {
    this.#db
      .prepare(
        'UPDATE _angarika_admin_users SET totp_secret = ?, totp_enabled_at = NULL WHERE id = ?',
      )
      .run(storedSecret, userId);
  }

  /** Подтверждение подключения: MFA включён, шаг сбрасывается. */
  enable(userId: string, enabledAt: string): MaybePromise<void> {
    this.#db
      .prepare(
        'UPDATE _angarika_admin_users SET totp_enabled_at = ?, totp_last_used_step = NULL WHERE id = ?',
      )
      .run(enabledAt, userId);
  }

  /** Полное выключение: секрет, отметка включения и последний шаг. */
  disable(userId: string): MaybePromise<void> {
    this.#db
      .prepare(
        `UPDATE _angarika_admin_users
            SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_used_step = NULL
          WHERE id = ?`,
      )
      .run(userId);
  }

  /** Атомарно «занимает» шаг TOTP: повторный код в том же окне не пройдёт. */
  claimTotpStep(userId: string, step: number): MaybePromise<boolean> {
    const changed = Number(
      this.#db
        .prepare(
          `UPDATE _angarika_admin_users
              SET totp_last_used_step = ?
            WHERE id = ?
              AND (totp_last_used_step IS NULL OR totp_last_used_step < ?)`,
        )
        .run(step, userId, step).changes,
    );
    return changed === 1;
  }

  /** Сколько резервных кодов ещё не использовано. */
  countRecoveryCodes(userId: string): MaybePromise<number> {
    const row = this.#db
      .prepare(
        'SELECT COUNT(*) AS count FROM _angarika_admin_recovery_codes WHERE used_at IS NULL AND user_id = ?',
      )
      .get(userId) as { readonly count: number };
    return row.count;
  }

  /** Перевыпускает резервные коды: старые гасятся вместе с историей использования. */
  replaceRecoveryCodes(
    userId: string,
    codes: readonly string[],
    createdAt: string,
  ): MaybePromise<void> {
    this.#db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(userId);
    const insert = this.#db.prepare(
      'INSERT INTO _angarika_admin_recovery_codes (code_hash, created_at, used_at, user_id) VALUES (?, ?, NULL, ?)',
    );
    for (const code of codes) insert.run(hashRecoveryCode(code), createdAt, userId);
  }

  /** Выключение/сброс 2FA: резервные коды больше не должны работать. */
  clearRecoveryCodes(userId: string): MaybePromise<void> {
    this.#db.prepare('DELETE FROM _angarika_admin_recovery_codes WHERE user_id = ?').run(userId);
  }

  /** Одноразовое использование резервного кода. */
  consumeRecoveryCode(code: string, at: string, userId: string): MaybePromise<boolean> {
    const hash = hashRecoveryCode(code);
    const row = this.#db
      .prepare(
        `SELECT code_hash FROM _angarika_admin_recovery_codes
          WHERE code_hash = ? AND user_id = ? AND used_at IS NULL`,
      )
      .get(hash, userId) as { readonly code_hash: string } | undefined;
    if (row === undefined) return false;
    this.#db
      .prepare('UPDATE _angarika_admin_recovery_codes SET used_at = ? WHERE code_hash = ?')
      .run(at, hash);
    return true;
  }
}
