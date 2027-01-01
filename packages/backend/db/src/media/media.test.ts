import { describeMediaContract } from '@angarika/testing';
import { MemoryMediaStore } from './media.js';

describeMediaContract('MemoryMediaStore', {
  create: () => new MemoryMediaStore(),
});
