import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  describeAtLeastOnceQueueContract,
  describeDeadLetterQueueContract,
  describeQueuePortContract,
  type ClockLike,
  type DeadLetterQueueHarness,
} from '@angarika/testing';
import { PostgresQueue, createPostgresQueue } from './queue.js';

const db = new PGlite();
const opened: PostgresQueue[] = [];
let sequence = 0;

function nextQueue(): string {
  sequence += 1;
  return `contract_${String(sequence)}`;
}

function createClock(): ClockLike {
  let now = Date.now();
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

afterEach(async () => {
  for (const queue of opened.splice(0)) await queue.close().catch(() => undefined);
});

afterAll(async () => {
  await db.close();
});

describeQueuePortContract(() => {
  const queue = createPostgresQueue(db, { queue: nextQueue() });
  opened.push(queue);
  return queue;
});

const visibilityMs = 30_000;
const maxAttempts = 5;
const pollIntervalMs = 100;
const clock = createClock();

const harness: DeadLetterQueueHarness = {
  single(options = {}) {
    const queue = createPostgresQueue(db, {
      queue: nextQueue(),
      visibilityTimeoutMs: visibilityMs,
      drainTimeoutMs: 5_000,
      pollIntervalMs,
      ...options,
    });
    opened.push(queue);
    return Promise.resolve(queue);
  },
  shared(count, options = {}) {
    const name = nextQueue();
    const queues = Array.from({ length: count }, () => {
      const queue = createPostgresQueue(db, {
        queue: name,
        visibilityTimeoutMs: visibilityMs,
        drainTimeoutMs: 5_000,
        pollIntervalMs,
        ...options,
      });
      opened.push(queue);
      return queue;
    });
    return Promise.resolve(queues);
  },
  clock,
  visibilityMs,
  maxAttempts,
  pollIntervalMs,
};

describeAtLeastOnceQueueContract(harness);
describeDeadLetterQueueContract(harness);

describe('PostgresQueue: валидация', () => {
  it('отклоняет пустое имя очереди', () => {
    expect(() => createPostgresQueue(db, { queue: '' })).toThrow(RangeError);
  });

  it('dlqRequeue неизвестной записи — DlqNotFoundError', async () => {
    const queue = createPostgresQueue(db, { queue: nextQueue() });
    opened.push(queue);
    await expect(queue.dlqRequeue('missing')).rejects.toMatchObject({ code: 'dlq_not_found' });
  });
});
