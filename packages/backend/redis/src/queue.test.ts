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

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

function crc16(value: string): number {
  let crc = 0;
  for (const byte of Buffer.from(value, 'utf8')) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) === 0 ? crc << 1 : (crc << 1) ^ 0x1021;
      crc &= 0xffff;
    }
  }
  return crc;
}

function redisSlot(key: string): number {
  const start = key.indexOf('{');
  if (start >= 0) {
    const end = key.indexOf('}', start + 1);
    if (end > start + 1) key = key.slice(start + 1, end);
  }
  return crc16(key) % 16384;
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

    const base = `angarika:queue:{${name}}:`;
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

  it('dlqList корректно делит записи с одинаковым failedAt', async () => {
    const name = nextQueue();
    const base = `angarika:queue:{${name}}:`;
    const queue = createRedisQueue(client, { queue: name, now: () => clock.now() });
    opened.push(queue);
    for (const id of ['a', 'b', 'c', 'd']) {
      await redis.hset(`${base}dead-data`, {
        [`${id}:name`]: 'dead.task',
        [`${id}:payload`]: '1',
        [`${id}:attempts`]: '1',
        [`${id}:error`]: 'boom',
      });
      await redis.zadd(`${base}dead`, 2_000_000, id);
    }

    const first = await queue.dlqList({ limit: 2 });
    expect(first.entries.map(({ id }) => id)).toEqual(['d', 'c']);
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error('нет cursor');
    const second = await queue.dlqList({ limit: 2, cursor });
    expect(second.entries.map(({ id }) => id)).toEqual(['b', 'a']);
  });

  it('TTL чистит DLQ без активного потребителя', async () => {
    const name = nextQueue();
    const base = `angarika:queue:{${name}}:`;
    const queue = createRedisQueue(client, {
      queue: name,
      now: () => clock.now(),
      failedTtlMs: 1000,
    });
    opened.push(queue);
    await redis.hset(`${base}dead-data`, {
      'old:name': 'dead.task',
      'old:payload': '1',
      'old:attempts': '1',
      'old:error': 'boom',
    });
    await redis.zadd(`${base}dead`, 1, 'old');

    await expect(queue.stats()).resolves.toMatchObject({ dead: 0 });
  });

  it('все пять ключей попадают в один слот Redis Cluster', async () => {
    const captured: string[][] = [];
    const capture = {
      status: 'ready',
      eval: (_script: string, ...args: unknown[]) => {
        const numberOfKeys = Number(args[0]);
        captured.push(args.slice(1, 1 + numberOfKeys).map(String));
        return Promise.resolve(1);
      },
    } as RedisEvalClient;
    const queue = createRedisQueue(capture, { queue: 'cluster-slot', now: () => 1 });
    await queue.enqueue('x', 1);
    await queue.close();

    expect(captured).toHaveLength(1);
    const slots = new Set(captured[0]?.map(redisSlot));
    expect(slots.size).toBe(1);
    expect(() => createRedisQueue(capture, { queue: 'bad{queue}' })).toThrow(RangeError);
  });

  it('\\u001f в name и payload не ломает claim', async () => {
    const queue = createRedisQueue(client, {
      queue: nextQueue(),
      now: () => clock.now(),
      pollIntervalMs: 50,
    });
    opened.push(queue);
    const name = 'task\u001fpart';
    const payload = { text: 'a\u001fb' };
    const seen: unknown[] = [];
    await queue.enqueue(name, payload);
    const consumer = await queue.openConsumer((task) => {
      expect(task.name).toBe(name);
      seen.push(task.payload);
    });
    await waitFor(() => seen.length === 1);
    await consumer.stop();
    expect(seen).toEqual([payload]);
  });

  it('единичная транзиентная ошибка claim не останавливает consumer', async () => {
    let failed = false;
    const flaky = {
      status: 'ready',
      eval: (script: string, ...args: unknown[]) => {
        if (script === QUEUE_SCRIPTS.claim.lua && !failed) {
          failed = true;
          // Реальный ioredis ReplyError не имеет .code — проверяем message.
          return Promise.reject(new Error('CLUSTERDOWN The cluster is down'));
        }
        const method = client.eval.bind(client) as (...values: unknown[]) => Promise<unknown>;
        return method(script, ...args);
      },
    } as RedisEvalClient;
    const queue = createRedisQueue(flaky, {
      queue: nextQueue(),
      now: () => clock.now(),
      pollIntervalMs: 50,
    });
    opened.push(queue);
    let delivered = false;
    await queue.enqueue('retry', 1);
    const consumer = await queue.openConsumer(() => {
      delivered = true;
    });
    await waitFor(() => delivered);
    await consumer.stop();
  });
});
