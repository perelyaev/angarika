import { describeRateLimitContract } from '@angarika/backend-testing';
import { createMemoryRateLimit } from './memory.js';

describeRateLimitContract('MemoryRateLimit', {
  create: () => createMemoryRateLimit(),
});
