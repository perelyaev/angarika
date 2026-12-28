import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const SCHEME = 'scrypt';
const SCHEME_VERSION = '2';
// OWASP: N=2^17, r=8, p=1 для scrypt. Версия 1 (N=2^14) остаётся
// проверяемой; при успешном входе хеш перевыпускается.
const N = 131_072;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAX_MEMORY = 256 * 1024 * 1024;
const MAX_CONCURRENT_SCRYPT = 2;

// 2^17 scrypt — 128 MiB на операцию. Без ограничения распределённый флуд
// логинов амплифицирует память/CPU; очередь держит не больше двух хешей.
let activeScrypt = 0;
const scryptWaiters: (() => void)[] = [];

async function withScryptSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeScrypt >= MAX_CONCURRENT_SCRYPT) {
    await new Promise<void>((resolve) => scryptWaiters.push(resolve));
  }
  activeScrypt += 1;
  try {
    return await work();
  } finally {
    activeScrypt -= 1;
    scryptWaiters.shift()?.();
  }
}

interface PasswordParts {
  readonly n: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { readonly N: number; readonly r: number; readonly p: number; readonly maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, derived) => {
      if (error !== null) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * Хеширует пароль владельца для передачи в createAdmin({ passwordHash }).
 * В коде и .env хранится только результат этой функции, не сам пароль.
 */
export async function hashAdminPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('hashAdminPassword: пароль должен быть непустой строкой');
  }
  const salt = randomBytes(SALT_LENGTH);
  const derived = await withScryptSlot(() =>
    scryptAsync(password, salt, KEY_LENGTH, {
      N,
      r: R,
      p: P,
      maxmem: MAX_MEMORY,
    }),
  );
  return [
    SCHEME,
    SCHEME_VERSION,
    String(N),
    String(R),
    String(P),
    salt.toString('base64url'),
    derived.toString('base64url'),
  ].join('$');
}

/** Проверяет пароль по хешу; повреждённый или чужой формат — не исключение, а false. */
export async function verifyAdminPassword(password: string, encoded: string): Promise<boolean> {
  if (typeof password !== 'string' || typeof encoded !== 'string') return false;
  const parsed = parsePasswordHash(encoded);
  if (parsed === null) return false;
  try {
    const derived = await withScryptSlot(() =>
      scryptAsync(password, parsed.salt, parsed.hash.length, {
        N: parsed.n,
        r: parsed.r,
        p: parsed.p,
        maxmem: MAX_MEMORY,
      }),
    );
    return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}

/** Проверка формата на старте приложения: конфигурация с битым хешем не должна жить. */
export function isAdminPasswordHash(encoded: string): boolean {
  return typeof encoded === 'string' && parsePasswordHash(encoded) !== null;
}

/** Нужно ли перехешировать пароль после успешного входа (старая версия/параметры). */
export function needsAdminPasswordRehash(encoded: string): boolean {
  const parsed = parsePasswordHash(encoded);
  return parsed === null || parsed.n < N || parsed.r !== R || parsed.p !== P;
}

function parsePasswordHash(encoded: string): PasswordParts | null {
  const parts = encoded.split('$');
  if (parts.length !== 7) return null;
  const [scheme, version, nText, rText, pText, saltText, hashText] = parts;
  if (scheme !== SCHEME || (version !== '1' && version !== SCHEME_VERSION)) return null;
  if (nText === undefined || rText === undefined || pText === undefined) return null;
  if (saltText === undefined || hashText === undefined) return null;

  const n = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  if (
    !Number.isInteger(n) ||
    n < 2 ||
    n > 1_048_576 ||
    (n & (n - 1)) !== 0 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16 ||
    n * r * 128 > MAX_MEMORY
  ) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/u.test(saltText) || !/^[A-Za-z0-9_-]+$/u.test(hashText)) return null;
  const salt = Buffer.from(saltText, 'base64url');
  const hash = Buffer.from(hashText, 'base64url');
  if (salt.length < 8 || hash.length < 16 || hash.length > 128) return null;
  return { n, r, p, salt, hash };
}
