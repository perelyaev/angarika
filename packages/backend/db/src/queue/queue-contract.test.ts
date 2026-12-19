import { describeQueuePortContract } from '@angarika/testing';
import { afterEach } from 'vitest';
import { createMemoryQueue } from './memory.js';

const opened: ReturnType<typeof createMemoryQueue>[] = [];

afterEach(async () => {
  for (const queue of opened.splice(0)) {
    await queue.close().catch(() => undefined);
  }
});

describeQueuePortContract(() => {
  const queue = createMemoryQueue();
  opened.push(queue);
  return queue;
});
