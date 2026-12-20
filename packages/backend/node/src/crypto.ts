import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Крипто-порт для JWT/HMAC/OTP; владелец контракта — пакет реализации. */
export interface CryptoPort {
  sign(payload: Uint8Array, key: Uint8Array): Uint8Array;
  verify(payload: Uint8Array, signature: Uint8Array, key: Uint8Array): boolean;
  randomBytes(size: number): Uint8Array;
}

/**
 * CryptoPort на node:crypto: HMAC-SHA256 и случайные байты.
 *
 * Сравнение — timingSafeEqual: обычное === утекает по времени и превращает
 * проверку подписи в оракул. Плата за это — обязательная проверка длины:
 * timingSafeEqual бросает на массивах разной длины, а это тоже утечка.
 */
export const nodeCrypto: CryptoPort = {
  sign(payload: Uint8Array, key: Uint8Array): Uint8Array {
    return createHmac('sha256', key).update(payload).digest();
  },

  verify(payload: Uint8Array, signature: Uint8Array, key: Uint8Array): boolean {
    const expected = createHmac('sha256', key).update(payload).digest();

    if (signature.length !== expected.length) return false;

    return timingSafeEqual(signature, expected);
  },

  randomBytes(size: number): Uint8Array {
    return randomBytes(size);
  },
};
