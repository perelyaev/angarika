import { createMemoryRateLimit } from '@angarika/core';
import { describeRateLimitContract } from './rate-limit-contract.js';

describeRateLimitContract('MemoryRateLimit', {
  create: () => createMemoryRateLimit(),
});
