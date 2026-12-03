import type { AuthPort, CryptoPort, Principal } from '@angarika/backend-core';
import { verifyJwt } from './jwt.js';

export interface JwtAuthOptions {
  /** Секрет HS256. Длина — ответственность приложения (≥32 байта для HS256). */
  key: Uint8Array;
  crypto: CryptoPort;
  /** Для тестов и детерминированных сценариев. */
  now?: () => number;
}

/** AuthPort поверх JWT: ядро извлекает токен, порт только проверяет. */
export function jwtAuth(options: JwtAuthOptions): AuthPort {
  return {
    verify(token: string): Principal | null {
      return verifyJwt(
        token,
        options.key,
        options.crypto,
        options.now === undefined ? {} : { now: options.now() },
      );
    },
  };
}
