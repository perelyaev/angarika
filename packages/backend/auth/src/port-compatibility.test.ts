import { describe, expectTypeOf, it } from 'vitest';
import type {
  AuthPort as CoreAuthPort,
  CryptoPort as CoreCryptoPort,
  Principal as CorePrincipal,
} from '@angarika/core';
import { nodeCrypto } from '@angarika/node';
import type { AuthPort, CryptoPort, Principal } from './port.js';

describe('структурные порты auth и контракт ядра', () => {
  it('jwtAuth и CryptoPort совместимы с core-типами без runtime-зависимости', () => {
    expectTypeOf<AuthPort>().toEqualTypeOf<CoreAuthPort>();
    expectTypeOf<Principal>().toEqualTypeOf<CorePrincipal>();
    expectTypeOf<CryptoPort>().toEqualTypeOf<CoreCryptoPort>();
    expectTypeOf(nodeCrypto).toExtend<CryptoPort>();
  });
});
