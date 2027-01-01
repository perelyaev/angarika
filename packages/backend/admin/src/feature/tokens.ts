import { createHash } from 'node:crypto';

/**
 * SHA-256 hex токена: в SQLite лежит только хеш, поэтому утечка файла БД не
 * даёт готовых cookie сессий и MFA-челленджей.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
