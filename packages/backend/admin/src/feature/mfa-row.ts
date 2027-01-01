/** Строка MFA-челленджа; общая для SQLite/PostgreSQL-хранилищ. */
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

/** Сколько попыток ввода кода допускается на один челлендж. */
export const MFA_MAX_ATTEMPTS = 5;
