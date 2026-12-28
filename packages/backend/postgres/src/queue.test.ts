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
import { QueueAckError } from '@angarika/db';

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

describe('PostgresQueue: атомарный перевод в DLQ', () => {
  it('ack между истечением visibility и claim не оставляет ложную DLQ-запись', async () => {
    const name = nextQueue();
    const clock = createClock();
    const queue = createPostgresQueue(db, {
      queue: name,
      visibilityTimeoutMs: 1_000,
      maxAttempts: 1,
      pollIntervalMs: 10,
      now: () => clock.now(),
    });
    opened.push(queue);
    await queue.enqueue('slow', { value: 1 });

    const now = clock.now();
    await db.query(
      `UPDATE queue_jobs
       SET status = 'reserved', reserved_until = $1, reserved_by = 'slow', attempts = 1
       WHERE queue = $2`,
      [now + 10, name],
    );
    clock.advance(20);

    let intervened = false;
    const racing = {
      query: async (
        sql: string,
        values?: unknown[],
      ): Promise<{ rows: Record<string, unknown>[] }> => {
        // Новый claim — один CTE; ack успевает до него. Старая реализация
        // сначала вставляла DLQ, поэтому ack между INSERT и DELETE оставлял
        // ложную запись.
        if (!intervened && sql.includes('WITH expired AS')) {
          intervened = true;
          await db.query('DELETE FROM queue_jobs WHERE queue = $1', [name]);
        }
        return db.query(sql, values);
      },
      exec: (sql: string) => db.exec(sql),
    };
    const second = createPostgresQueue(racing, {
      queue: name,
      visibilityTimeoutMs: 1_000,
      maxAttempts: 1,
      pollIntervalMs: 10,
      now: () => clock.now(),
    });
    opened.push(second);

    const consumer = await second.openConsumer(() => {
      throw new Error('истёкшая задача не должна доставляться после ack');
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await consumer.stop();
    await second.close();

    expect(intervened).toBe(true);
    expect(await queue.stats()).toMatchObject({ queued: 0, reserved: 0, dead: 0 });
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

describe('PostgresQueue: close и ack/nack', () => {
  it('close дожидается in-flight success и не оставляет reserved', async () => {
    const name = nextQueue();
    const queue = createPostgresQueue(db, { queue: name, pollIntervalMs: 10 });
    opened.push(queue);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;

    await queue.enqueue('slow', 1);
    const consumer = await queue.openConsumer(async () => {
      started = true;
      await gate;
    });
    await waitFor(() => started);

    const closing = queue.close();
    release();
    await closing;
    await consumer.done;

    const rows = await db.query('SELECT status FROM queue_jobs WHERE queue = $1', [name]);
    expect(rows.rows).toHaveLength(0);
  });

  it('close дожидается in-flight failure и записывает nack', async () => {
    const name = nextQueue();
    const queue = createPostgresQueue(db, { queue: name, pollIntervalMs: 10 });
    opened.push(queue);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;

    await queue.enqueue('failing', 1);
    const consumer = await queue.openConsumer(async () => {
      started = true;
      await gate;
      throw new Error('boom');
    });
    await waitFor(() => started);

    const closing = queue.close();
    release();
    await closing;
    await consumer.done;

    const rows = await db.query(
      'SELECT status, attempts, last_error FROM queue_jobs WHERE queue = $1',
      [name],
    );
    expect(rows.rows).toMatchObject([{ status: 'queued', attempts: 1, last_error: 'boom' }]);
  });

  it('повторный close возвращает тот же promise и не висит после drain timeout', async () => {
    const name = nextQueue();
    const queue = createPostgresQueue(db, {
      queue: name,
      pollIntervalMs: 10,
      drainTimeoutMs: 50,
    });
    opened.push(queue);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;

    await queue.enqueue('hung', 1);
    const consumer = await queue.openConsumer(async () => {
      started = true;
      await gate;
    });
    await waitFor(() => started);

    const first = queue.close();
    const second = queue.close();
    expect(second).toBe(first);
    await first;

    const released = await db.query<{
      status: string;
      reserved_by: string | null;
      available_at: string | number;
    }>('SELECT status, reserved_by, available_at FROM queue_jobs WHERE queue = $1', [name]);
    expect(released.rows).toMatchObject([{ status: 'queued', reserved_by: null }]);
    expect(Number(released.rows[0]?.available_at)).toBeGreaterThan(Date.now());

    release();
    await consumer.done;
  });
});

describe('PostgresQueue: DLQ и типы', () => {
  it('failed_at из int8-строки приводится к number и курсор работает', async () => {
    const failedAt = '1766550000000';
    let calls = 0;
    const pool = {
      query: (sql: string) => {
        if (sql.includes('FROM queue_dead_letters') && sql.includes('LIMIT')) {
          calls += 1;
          return Promise.resolve({
            rows:
              calls === 1
                ? [
                    {
                      id: 'dead-1',
                      name: 'task',
                      payload: '1',
                      attempts: 1,
                      error: null,
                      failed_at: failedAt,
                    },
                    {
                      id: 'dead-2',
                      name: 'task',
                      payload: '2',
                      attempts: 1,
                      error: null,
                      failed_at: String(Number(failedAt) - 1),
                    },
                  ]
                : [
                    {
                      id: 'dead-2',
                      name: 'task',
                      payload: '2',
                      attempts: 1,
                      error: null,
                      failed_at: String(Number(failedAt) - 1),
                    },
                  ],
          });
        }
        return Promise.resolve({ rows: [] });
      },
    };
    const queue = createPostgresQueue(pool, { queue: 'int8' });
    opened.push(queue);

    const page = await queue.dlqList({ limit: 1 });
    expect(page.entries[0]?.failedAt).toBe(Number(failedAt));
    expect(page.nextCursor).toBeDefined();
    const cursor = page.nextCursor;
    if (cursor === undefined) throw new Error('нет cursor');
    const second = await queue.dlqList({ limit: 1, cursor });
    expect(second.entries.map(({ id }) => id)).toEqual(['dead-2']);
  });

  it('dlqList: новые записи первыми и стабильный cursor', async () => {
    const name = nextQueue();
    const queue = createPostgresQueue(db, { queue: name, pollIntervalMs: 10 });
    opened.push(queue);
    await queue.stats(); // создаёт схему

    const base = Date.now() + 1_000_000;
    for (const [id, failedAt] of [
      ['dead-a', base],
      ['dead-b', base + 1],
      ['dead-c', base + 1],
    ] as const) {
      await db.query(
        `INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
         VALUES ($1, $2, 'task', '1', 1, NULL, $3)`,
        [id, name, failedAt],
      );
    }

    const first = await queue.dlqList({ limit: 2 });
    expect(first.entries.map(({ id }) => id)).toEqual(['dead-c', 'dead-b']);
    expect(first.nextCursor).toBeDefined();
    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error('нет cursor');
    const second = await queue.dlqList({ limit: 2, cursor });
    expect(second.entries.map(({ id }) => id)).toEqual(['dead-a']);
  });

  it('raw payload не роняет dlqList, а dlqRequeue даёт CannotRequeueError', async () => {
    const name = nextQueue();
    const queue = createPostgresQueue(db, { queue: name, pollIntervalMs: 10 });
    opened.push(queue);
    await queue.stats();
    await db.query(
      `INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
       VALUES ('raw', $1, 'task', 'not-json', 1, NULL, $2)`,
      [name, Date.now() + 1_000_000],
    );

    const page = await queue.dlqList();
    expect(page.entries[0]?.payload).toBe('not-json');
    await expect(queue.dlqRequeue('raw')).rejects.toMatchObject({ code: 'raw_payload' });
  });

  it('TTL чистит DLQ без активного потребителя', async () => {
    const name = nextQueue();
    const now = 1_000_000;
    const queue = createPostgresQueue(db, {
      queue: name,
      pollIntervalMs: 10,
      failedTtlMs: 1_000,
      now: () => now,
    });
    opened.push(queue);
    await queue.stats();
    await db.query(
      `INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
       VALUES ('old', $1, 'task', '1', 1, NULL, 1000)`,
      [name],
    );

    await expect(queue.stats()).resolves.toMatchObject({ dead: 0 });
  });

  it('delayMs требует целое число', async () => {
    const queue = createPostgresQueue(db, { queue: nextQueue(), pollIntervalMs: 10 });
    opened.push(queue);
    await expect(queue.enqueue('x', 1, { delayMs: 1.5 })).rejects.toBeInstanceOf(RangeError);
  });
});

describe('PostgresQueue: ошибки', () => {
  it('non-transient ошибка claim пробрасывается из consumer.done', async () => {
    const pool = {
      query: (sql: string) => {
        if (sql.includes('CREATE')) return Promise.resolve({ rows: [] });
        if (sql.includes('RETURNING job.id')) {
          return Promise.reject(Object.assign(new Error('missing table'), { code: '42P01' }));
        }
        return Promise.resolve({ rows: [] });
      },
    };
    const queue = createPostgresQueue(pool, { queue: 'claim-errors', pollIntervalMs: 10 });
    opened.push(queue);
    const consumer = await queue.openConsumer(() => undefined);

    await expect(consumer.done).rejects.toThrow('missing table');
    await queue.close();
  });

  it('сбой ack оборачивается в QueueAckError', async () => {
    let claims = 0;
    const pool = {
      query: (sql: string) => {
        if (sql.includes('CREATE')) return Promise.resolve({ rows: [] });
        if (sql.includes('RETURNING job.id')) {
          claims += 1;
          return Promise.resolve({
            rows: claims === 1 ? [{ id: 'task-1', name: 'n', payload: '{}', attempts: 1 }] : [],
          });
        }
        if (sql.includes('id = $1 AND reserved_by = $2')) {
          return Promise.reject(new Error('ack failed'));
        }
        return Promise.resolve({ rows: [] });
      },
    };
    const queue = createPostgresQueue(pool, { queue: 'ack-errors', pollIntervalMs: 10 });
    opened.push(queue);
    let caught: unknown;
    const consumer = await queue.openConsumer(() => undefined, {
      onError(error) {
        caught = error;
      },
    });

    await waitFor(() => caught !== undefined);
    await consumer.stop();
    await queue.close();

    expect(caught).toBeInstanceOf(QueueAckError);
    expect(caught).toMatchObject({ operation: 'ack', taskId: 'task-1' });
  });
});
