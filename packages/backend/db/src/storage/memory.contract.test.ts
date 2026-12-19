import { describeStorageContract } from '@angarika/testing';
import { MemoryStorage } from './memory.js';

describeStorageContract('MemoryStorage', {
  create: () => new MemoryStorage(),
});
