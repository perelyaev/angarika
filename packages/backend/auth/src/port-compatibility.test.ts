import { describe, expectTypeOf, it } from 'vitest';
import type { AuthPort as CoreAuthPort, Principal as CorePrincipal } from '@angarika/core';
import { nodeCrypto, type CryptoPort as NodeCryptoPort } from '@angarika/node';
import type { AuthPort, CryptoPort, Principal } from './port.js';

describe('структурные порты auth и контракт ядра', () => {
  it('AuthPort и CryptoPort совместимы с core-типами без runtime-зависимости', () => {
    expectTypeOf<AuthPort>().toEqualTypeOf<CoreAuthPort>();
    expectTypeOf<Principal>().toEqualTypeOf<CorePrincipal>();
    expectTypeOf<CryptoPort>().toEqualTypeOf<NodeCryptoPort>();
    expectTypeOf(nodeCrypto).toExtend<CryptoPort>();
  });
});
