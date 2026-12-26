import { afterAll, afterEach, describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import {
  describeAtLeastOnceQueueContract,
  describeDeadLetterQueueContract,
  describeQueuePortContract,
  type ClockLike,
  type CreateOptions,
  type DeadLetterQueueHarness,
} from '@angarika/testing';
import type { RedisEvalClient } from './client.js';
import { QUEUE_SCRIPTS, RedisQueue, createRedisQueue } from './queue.js';

const redis = new Redis();
const commandByScript = new Map<string, string>();

for (const [name, script] of Object.entries(QUEUE_SCRIPTS)) {
  const command = `angarika_queue_${name}`;
  redis.defineCommand(command, { numberOfKeys: script.numberOfKeys, lua: script.lua });
  commandByScript.set(script.lua, command);
}

/**
 * ioredis-mock компилирует EVAL при каждом вызове; defineCommand кэширует
 * скрипты, поэтому контракт с pollIntervalMs=100 остаётся быстрым.
 */
const client = {
  status: 'ready',
  eval: (_script: string, ...args: unknown[]) => {
    const command = commandByScript.get(_script);
    if (command === undefined) throw new Error('RedisQueue: неизвестный скрипт');
    const numberOfKeys = Number(args[0]);
    const keys = args.slice(1, 1 + numberOfKeys).map(String);
    const values = args.slice(1 + numberOfKeys).map(String);
    const methods = redis as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const method = methods[command];
    if (method === undefined) throw new Error(`RedisQueue: нет команды ${command}`);
    return method.call(redis, ...keys, ...values);
  },
} as RedisEvalClient;

const opened: RedisQueue[] = [];
let sequence = 0;

function nextQueue(): string {
  sequence += 1;
  return `contract_${String(sequence)}`;
}

function createClock(): ClockLike {
  let now = 1_000_000;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

const clock = createClock();
const visibilityMs = 30_000;
const maxAttempts = 5;
const pollIntervalMs = 100;

afterEach(async () => {
  for (const queue of opened.splice(0)) await queue.close().catch(() => undefined);
});

afterAll(() => {
  redis.disconnect();
});

function makeQueue(options: CreateOptions = {}): RedisQueue {
  const queue = createRedisQueue(client, {
    queue: nextQueue(),
    visibilityTimeoutMs: visibilityMs,
    drainTimeoutMs: 5_000,
    pollIntervalMs,
    ...options,
    now: options.now ?? (() => clock.now()),
  });
  opened.push(queue);
  return queue;
}

const harness: DeadLetterQueueHarness = {
  single: (options = {}) => Promise.resolve(makeQueue(options)),
  shared: (count, options = {}) => {
    const name = nextQueue();
    const queues = Array.from({ length: count }, () => {
      const queue = createRedisQueue(client, {
        queue: name,
        visibilityTimeoutMs: visibilityMs,
        drainTimeoutMs: 5_000,
        pollIntervalMs,
        ...options,
        now: options.now ?? (() => clock.now()),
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

describeQueuePortContract(() => makeQueue());
describeAtLeastOnceQueueContract(harness);
describeDeadLetterQueueContract(harness);

describe('RedisQueue: валидация и DLQ', () => {
  it('отклоняет пустое имя очереди и дробный delayMs', async () => {
    expect(() => createRedisQueue(client, { queue: '' })).toThrow(RangeError);

    const queue = createRedisQueue(client, { queue: nextQueue(), now: () => clock.now() });
    opened.push(queue);
    await expect(queue.enqueue('x', 1, { delayMs: 1.5 })).rejects.toBeInstanceOf(RangeError);
  });

  it('dlqRequeue неизвестной записи — DlqNotFoundError', async () => {
    const queue = createRedisQueue(client, { queue: nextQueue(), now: () => clock.now() });
    opened.push(queue);
    await expect(queue.dlqRequeue('missing')).rejects.toMatchObject({ code: 'dlq_not_found' });
  });

  it('dlqList пагинирует по failedAt, raw payload не роняет листинг', async () => {
    const name = nextQueue();
    const queue = createRedisQueue(client, { queue: name, now: () => clock.now() });
    opened.push(queue);

    const base = `angarika:queue:${name}:`;
    const dead = `${base}dead-data`;
    const entries = [
      ['raw', 'not-json', 2_000_000],
      ['newer', '1', 2_000_001],
      ['older', '2', 1_999_999],
    ] as const;
    for (const [id, payload, failedAt] of entries) {
      await redis.hset(dead, {
        [`${id}:name`]: 'dead.task',
        [`${id}:payload`]: payload,
        [`${id}:attempts`]: '1',
        [`${id}:error`]: 'boom',
      });
      await redis.zadd(`${base}dead`, failedAt, id);
    }

    const first = await queue.dlqList({ limit: 2 });
    expect(first.entries.map(({ id }) => id)).toEqual(['newer', 'raw']);
    expect(first.entries[1]?.payload).toBe('not-json');
    expect(first.nextCursor).toBeDefined();

    const page = await queue.dlqList({ limit: 1 });
    expect(page.entries[0]?.id).toBe('newer');
    const cursor = page.nextCursor;
    if (cursor === undefined) throw new Error('нет cursor');
    const second = await queue.dlqList({ limit: 1, cursor });
    expect(second.entries[0]?.id).toBe('raw');

    await expect(queue.dlqRequeue('raw')).rejects.toMatchObject({ code: 'raw_payload' });
    const requeued = await queue.dlqRequeue('newer');
    expect(typeof requeued.taskId).toBe('string');
    await expect(queue.stats()).resolves.toMatchObject({ dead: 3, queued: 1 });
  });
});
