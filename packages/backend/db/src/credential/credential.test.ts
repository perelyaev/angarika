import { describeCredentialContract } from '@angarika/testing';
import { MemoryCredentialStore } from './credential.js';

describeCredentialContract('MemoryCredentialStore', {
  create: () => new MemoryCredentialStore(),
  seed: async (store) => {
    if (store instanceof MemoryCredentialStore) {
      await store.seed({
        userId: 'u1',
        passwordHash: 'hash',
        totpSecret: null,
        totpEnabledAt: null,
      });
    }
  },
});
