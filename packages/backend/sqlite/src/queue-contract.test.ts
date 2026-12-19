import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach } from 'vitest';
import {
  describeAtLeastOnceQueueContract,
  describeDeadLetterQueueContract,
  describeQueuePortContract,
  type ClockLike,
  type DeadLetterQueueHarness,
} from '@angarika/testing';
import { createQueue as createSqliteQueue } from './index.js';

const directory = mkdtempSync(join(tmpdir(), 'angarika-sqlite-contract-'));
let sequence = 0;
const opened: ReturnType<typeof createSqliteQueue>[] = [];

function databaseFile(): string {
  sequence += 1;
  return join(directory, `queue-${String(sequence)}.sqlite`);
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

afterAll(() => {
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch {
    // SQLite на Windows может держать WAL-файлы до завершения процесса.
  }
});

afterEach(async () => {
  for (const queue of opened.splice(0)) {
    await queue.close().catch(() => undefined);
  }
});

describeQueuePortContract(() => {
  const queue = createSqliteQueue({ filename: databaseFile() });
  opened.push(queue);
  return queue;
});

const visibilityMs = 30_000;
const maxAttempts = 5;
const pollIntervalMs = 100;
const clock = createClock();

const harness: DeadLetterQueueHarness = {
  single(options = {}) {
    const queue = createSqliteQueue({
      filename: databaseFile(),
      visibilityTimeoutMs: visibilityMs,
      drainTimeoutMs: 5000,
      pollIntervalMs,
      ...options,
    });
    opened.push(queue);
    return Promise.resolve(queue);
  },
  shared(count, options = {}) {
    const filename = databaseFile();
    const queues = Array.from({ length: count }, () => {
      const queue = createSqliteQueue({
        filename,
        visibilityTimeoutMs: visibilityMs,
        drainTimeoutMs: 5000,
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
