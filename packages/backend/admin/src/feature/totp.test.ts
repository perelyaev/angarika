import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  buildOtpauthUrl,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  normalizeRecoveryCode,
  totpCode,
  verifyTotp,
} from './totp.js';

/** Секрет из RFC 6238, приложение A. */
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890', 'utf8'));

describe('TOTP', () => {
  it('кодирует и декодирует base32 без потерь', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const decoded = base32Decode(RFC_SECRET.toLowerCase());
    expect(decoded.toString('utf8')).toBe('12345678901234567890');
    expect(() => base32Decode('1111')).toThrow(TypeError);
  });

  it('совпадает с векторами RFC 6238', () => {
    expect(totpCode(RFC_SECRET, 59_000)).toBe('287082');
    expect(totpCode(RFC_SECRET, 1_111_111_109_000)).toBe('081804');
    expect(totpCode(RFC_SECRET, 1_111_111_111_000)).toBe('050471');
    expect(totpCode(RFC_SECRET, 1_234_567_890_000)).toBe('005924');
    expect(totpCode(RFC_SECRET, 2_000_000_000_000)).toBe('279037');
  });

  it('принимает код с окном и отклоняет чужие значения', () => {
    const now = 1_234_567_890_000;
    const code = totpCode(RFC_SECRET, now);
    expect(verifyTotp(RFC_SECRET, code, now)).toBe(true);
    expect(verifyTotp(RFC_SECRET, code, now + 30_000)).toBe(true);
    expect(verifyTotp(RFC_SECRET, code, now + 5 * 60_000)).toBe(false);
    expect(verifyTotp(RFC_SECRET, '000000', now)).toBe(false);
    expect(verifyTotp(RFC_SECRET, 'abc', now)).toBe(false);
    expect(verifyTotp(generateTotpSecret(), code, now)).toBe(false);
  });

  it('строит otpauth-ссылку с параметрами приложения', () => {
    const url = buildOtpauthUrl({
      secret: RFC_SECRET,
      issuer: 'Angarika Admin',
      account: 'owner@angarika.ru',
    });
    expect(url).toContain('otpauth://totp/Angarika%20Admin:owner%40angarika.ru?');
    expect(url).toContain(`secret=${RFC_SECRET}`);
    expect(url).toContain('algorithm=SHA1');
    expect(url).toContain('digits=6');
    expect(url).toContain('period=30');
  });

  it('генерирует одноразовые резервные коды', () => {
    const codes = generateRecoveryCodes(3);
    expect(codes).toHaveLength(3);
    expect(new Set(codes).size).toBe(3);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/u);
    expect(normalizeRecoveryCode(codes[0] ?? '')).toMatch(/^[A-Z0-9]{10}$/u);
    expect(hashRecoveryCode(codes[0] ?? '')).toBe(
      hashRecoveryCode(` ${(codes[0] ?? '').toLowerCase()} `),
    );
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/u);
  });
});
