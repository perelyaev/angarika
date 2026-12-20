/**
 * Структурные типы порта аутентификации и криптографии.
 *
 * Владелец публичного контракта для guard'ов — @angarika/core. Auth-пакет
 * реализует его структурно и не импортирует ядро в рантайме; совместимость
 * с core-типами проверяется type-level тестом.
 */
export interface Principal {
  readonly id: string;
  readonly roles?: readonly string[];
}

export interface AuthPort {
  verify(token: string): Principal | null;
}

export interface CryptoPort {
  sign(payload: Uint8Array, key: Uint8Array): Uint8Array;
  verify(payload: Uint8Array, signature: Uint8Array, key: Uint8Array): boolean;
  randomBytes(size: number): Uint8Array;
}
