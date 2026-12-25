import { createClient } from 'redis';
import { Redis as IORedis } from 'ioredis';
import { describe, it } from 'vitest';
import { createRedisRateLimit } from './rate-limit.js';

declare const nodeClient: ReturnType<typeof createClient>;
declare const ioClient: IORedis;

describe('совместимость типов с реальными клиентами', () => {
  it.skip('принимает node-redis и ioredis', () => {
    createRedisRateLimit(nodeClient);
    createRedisRateLimit(ioClient);
  });
});
