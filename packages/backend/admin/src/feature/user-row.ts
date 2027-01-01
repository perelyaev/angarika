/** Строка пользователя Admin; общая для SQLite/PostgreSQL-хранилищ. */
export interface UserRow {
  readonly id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly role: string;
  readonly totp_secret: string | null;
  readonly totp_enabled_at: string | null;
  readonly disabled_at: string | null;
  readonly created_at: string;
  readonly created_by: string;
}

export interface CreateUserRecord {
  readonly id: string;
  readonly username: string;
  readonly passwordHash: string;
  readonly role: string;
  readonly createdAt: string;
  readonly createdBy: string;
}

const ROLES = new Set(['owner', 'editor', 'viewer']);

export function isAdminRole(value: unknown): value is 'owner' | 'editor' | 'viewer' {
  return typeof value === 'string' && ROLES.has(value);
}
