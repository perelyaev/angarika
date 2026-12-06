import { describeStorageContract } from '@angarika/backend-testing';
import { MemoryStorage } from './memory.js';

describeStorageContract('MemoryStorage', {
  create: () => new MemoryStorage(),
});
