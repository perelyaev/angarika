import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import {
  describeAtLeastOnceQueueContract,
  describeQueuePortContract,
  type ClockLike,
  type QueueHarness,
} from '@angarika/testing';
import { createSqliteQueue } from './index.js';

const directory = mkdtempSync(join(tmpdir(), 'angarika-sqlite-contract-'));
let sequence = 0;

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

describeQueuePortContract(() => createSqliteQueue({ filename: databaseFile() }));

const visibilityMs = 30_000;
const maxAttempts = 5;
const pollIntervalMs = 100;
const clock = createClock();

const harness: QueueHarness = {
  single(options = {}) {
    return Promise.resolve(
      createSqliteQueue({
        filename: databaseFile(),
        visibilityTimeoutMs: visibilityMs,
        drainTimeoutMs: 5000,
        pollIntervalMs,
        ...options,
      }),
    );
  },
  shared(count, options = {}) {
    const filename = databaseFile();
    return Promise.resolve(
      Array.from({ length: count }, () =>
        createSqliteQueue({
          filename,
          visibilityTimeoutMs: visibilityMs,
          drainTimeoutMs: 5000,
          pollIntervalMs,
          ...options,
        }),
      ),
    );
  },
  clock,
  visibilityMs,
  maxAttempts,
  pollIntervalMs,
};

describeAtLeastOnceQueueContract(harness);
