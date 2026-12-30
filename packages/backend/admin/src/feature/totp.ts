import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * TOTP (RFC 6238) на SHA-1: совместимо с Google Authenticator, 1Password,
 * Aegis и другими приложениями. Никаких зависимостей — только node:crypto.
 */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const SECRET_BYTES = 20;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const TOTP_STEP_SECONDS = STEP_SECONDS;
export const TOTP_DIGITS = DIGITS;
/**
 * Секрет TOTP можно хранить зашифрованным: AES-256-GCM с ключом из окружения.
 * Формат: `enc:v1:<iv>:<tag>:<ciphertext>` в base64url.
 */
export const ENCRYPTED_TOTP_PREFIX = 'enc:v1:';

export function isEncryptedTotpSecret(value: string): boolean {
  return value.startsWith(ENCRYPTED_TOTP_PREFIX);
}

export function encryptTotpSecret(secret: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_TOTP_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/** `null`, если значение повреждено или ключ не тот: вызывающий решает, что делать. */
export function decryptTotpSecret(value: string, key: Buffer): string | null {
  if (!isEncryptedTotpSecret(value)) return value;
  const parts = value.slice(ENCRYPTED_TOTP_PREFIX.length).split(':');
  if (parts.length !== 3) return null;
  const [ivRaw, tagRaw, ciphertextRaw] = parts;
  if (ivRaw === undefined || tagRaw === undefined || ciphertextRaw === undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextRaw, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET.charAt((value >>> (bits - 5)) & 31);
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET.charAt((value << (5 - bits)) & 31);
  return output;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s-]/gu, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new TypeError('base32: неизвестный символ');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Новый секрет: 160 бит, как рекомендует RFC 4226. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

export function totpCode(secret: string, timestampMs: number): string {
  const counter = Math.floor(timestampMs / 1000 / STEP_SECONDS);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Возвращает номер совпавшего шага времени (counter) или `null`.
 * Номер нужен вызывающему, чтобы «занять» шаг и не принимать код повторно.
 */
export function findTotpStep(
  secret: string,
  code: string,
  timestampMs: number,
  window = 1,
): number | null {
  const normalized = code.replace(/\s/gu, '');
  if (!new RegExp(`^\\d{${String(DIGITS)}}$`, 'u').test(normalized)) return null;
  const current = Math.floor(timestampMs / 1000 / STEP_SECONDS);
  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + offset;
    const candidate = totpCode(secret, step * STEP_SECONDS * 1000);
    if (safeEqual(candidate, normalized)) return step;
  }
  return null;
}

/** Проверка кода с окном ±30 с на расхождение часов. */
export function verifyTotp(secret: string, code: string, timestampMs: number, window = 1): boolean {
  return findTotpStep(secret, code, timestampMs, window) !== null;
}

/** `otpauth://`-ссылка для ручного добавления в приложение-аутентификатор. */
export function buildOtpauthUrl(input: {
  readonly secret: string;
  readonly issuer: string;
  readonly account: string;
}): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Резервные коды: 10 одноразовых строк вида `ABCDE-FGHJK`. */
export function generateRecoveryCodes(count = 10): readonly string[] {
  const codes: string[] = [];
  for (let index = 0; index < count; index += 1) {
    let code = '';
    const bytes = randomBytes(10);
    for (const byte of bytes) code += RECOVERY_ALPHABET.charAt(byte % RECOVERY_ALPHABET.length);
    codes.push(`${code.slice(0, 5)}-${code.slice(5)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return code.replace(/[^a-z0-9]/giu, '').toUpperCase();
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normalizeRecoveryCode(code), 'utf8').digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  if (leftBytes.length !== rightBytes.length) return false;
  return timingSafeEqual(leftBytes, rightBytes);
}
