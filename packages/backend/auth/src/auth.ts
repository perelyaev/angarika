import type { AuthPort, CryptoPort, Principal } from './port.js';
import { verifyJwt } from './jwt.js';

export interface JwtAuthOptions {
  /** Секрет HS256. Длина — ответственность приложения (≥32 байта для HS256). */
  key: Uint8Array;
  crypto: CryptoPort;
  /** Проверяется только при заданном значении. */
  issuer?: string;
  /** Проверяется только при заданном значении. */
  audience?: string;
  /** Допустимый clock skew в секундах; по умолчанию 0. */
  leewaySeconds?: number;
  /** Для тестов и детерминированных сценариев. */
  now?: () => number;
}

/** AuthPort поверх JWT: ядро извлекает токен, порт только проверяет. */
export function createJwtAuth(options: JwtAuthOptions): AuthPort {
  if (options.key.length < 32) {
    throw new RangeError('JWT HS256: ключ должен быть не короче 32 байт');
  }

  return {
    verify(token: string): Principal | null {
      return verifyJwt(token, options.key, options.crypto, {
        ...(options.now === undefined ? {} : { now: options.now() }),
        ...(options.issuer === undefined ? {} : { issuer: options.issuer }),
        ...(options.audience === undefined ? {} : { audience: options.audience }),
        ...(options.leewaySeconds === undefined ? {} : { leewaySeconds: options.leewaySeconds }),
      });
    },
  };
}

/** @deprecated Используйте createJwtAuth(); алиас сохранён для 2.x. */
export const jwtAuth: typeof createJwtAuth = createJwtAuth;
