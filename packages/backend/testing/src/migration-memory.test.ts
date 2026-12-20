import { describeMigrationStoreContract } from './migration-store-contract.js';
import { createMemoryMigrationStore } from './memory-migration-store.js';

describeMigrationStoreContract('MemoryMigrationStore', {
  create: () => createMemoryMigrationStore(),
});
