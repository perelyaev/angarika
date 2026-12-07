import { describeRateLimitContract } from '@angarika/testing';
import { createMemoryRateLimit } from './memory.js';

describeRateLimitContract('MemoryRateLimit', {
  create: () => createMemoryRateLimit(),
});
