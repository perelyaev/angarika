import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CLI_BIN,
  createTempDir,
  enqueueQueueTask,
  QUEUE_ERROR_WORKER,
  QUEUE_SLOW_WORKER,
  queueFile,
  readSqlite,
  removeTempDirs,
  runBin,
  waitFor,
  writeQueueProject,
  type QueueProjectOptions,
} from './helpers.js';

afterEach(removeTempDirs);
afterAll(removeTempDirs);

async function project(options: QueueProjectOptions = {}): Promise<string> {
  const directory = await createTempDir('angarika-queue-e2e-');
  await writeQueueProject(directory, options);
  return directory;
}

interface QueueEvent {
  readonly event: string;
  readonly workerId?: string;
  readonly task?: { readonly id: string; readonly name: string };
  readonly reason?: string;
  readonly signal?: string;
  readonly error?: string;
}

function parseEvents(stdout: string): QueueEvent[] {
  return stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as QueueEvent);
}

function deadCount(directory: string): number {
  return readSqlite(queueFile(directory), (db) => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM queue_dead_letters').get() as
      Record<string, unknown> | undefined;

    return Number(row?.count ?? -1);
  });
}

interface SpawnedQueue {
  readonly child: ChildProcess;
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  output(): { stdout: string; stderr: string };
}

function spawnQueue(
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): SpawnedQueue {
  let stdout = '';
  let stderr = '';

  const child = spawn(process.execPath, [CLI_BIN, ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1', ...env },
  });

  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveClose) => {
      child.once('close', (code, signal) => {
        resolveClose({ code, signal: signal ?? null });
      });
    },
  );

  return { child, closed, output: () => ({ stdout, stderr }) };
}

describe('e2e queue:work: реальный bin и SQLite', () => {
  it('--once --json обрабатывает задачу: start → task → done → stop', async () => {
    const directory = await project();
    const log = join(directory, 'processed.log');
    enqueueQueueTask(directory, { name: 'demo', payload: { n: 1 } });

    const result = runBin(directory, ['queue:work', '--once', '--json'], {
      env: { QUEUE_TASK_LOG: log },
    });

    expect(result.code).toBe(0);
    const events = parseEvents(result.stdout);
    expect(events.map((event) => event.event)).toEqual(['start', 'task', 'done', 'stop']);
    expect(events[3]?.reason).toBe('drained');

    const processed = JSON.parse((await readFile(log, 'utf8')).trim()) as {
      name: string;
      payload: unknown;
    };
    expect(processed.name).toBe('demo');
    expect(processed.payload).toEqual({ n: 1 });
  });

  it('worker id уникален между запусками', async () => {
    const directory = await project();
    const log = join(directory, 'processed.log');
    const env = { QUEUE_TASK_LOG: log };

    enqueueQueueTask(directory, { name: 'one' });
    const first = parseEvents(
      runBin(directory, ['queue:work', '--once', '--json'], { env }).stdout,
    );
    enqueueQueueTask(directory, { name: 'two' });
    const second = parseEvents(
      runBin(directory, ['queue:work', '--once', '--json'], { env }).stdout,
    );

    expect(first[0]?.workerId).toBeTruthy();
    expect(second[0]?.workerId).toBeTruthy();
    expect(first[0]?.workerId).not.toBe(second[0]?.workerId);
  });

  it('--queue обрабатывает именованную очередь', async () => {
    const directory = await project();
    const log = join(directory, 'processed.log');
    enqueueQueueTask(directory, { name: 'custom-task', queue: 'custom' });

    const result = runBin(directory, ['queue:work', '--once', '--queue', 'custom', '--json'], {
      env: { QUEUE_TASK_LOG: log },
    });

    expect(result.code).toBe(0);
    expect((await readFile(log, 'utf8')).trim()).toContain('custom-task');
  });

  it('ошибка handler-а: error-событие, DLQ, exit 0', async () => {
    const directory = await project({ handlerBody: QUEUE_ERROR_WORKER });
    enqueueQueueTask(directory, { name: 'broken', payload: {} });

    const result = runBin(directory, ['queue:work', '--once', '--json']);

    expect(result.code).toBe(0);
    const events = parseEvents(result.stdout);
    expect(events.map((event) => event.event)).toContain('error');
    expect(events.at(-1)?.event).toBe('stop');
    expect(deadCount(directory)).toBe(1);
  });

  it('без пакета @angarika/sqlite — exit 3', async () => {
    const directory = await project({ packages: false });

    const result = runBin(directory, ['queue:work', '--once']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/sqlite');
    expect(result.stderr).toContain('Установите его как зависимость проекта');
  });

  it.skipIf(process.platform === 'win32')('SIGTERM: drain и exit 0', async () => {
    const directory = await project();
    const cli = spawnQueue(directory, ['queue:work', '--json']);

    await waitFor(() => cli.output().stdout.includes('"event":"start"'));

    cli.child.kill('SIGTERM');
    const closed = await cli.closed;

    expect(closed.code).toBe(0);
    const events = parseEvents(cli.output().stdout);
    expect(events.at(-1)?.event).toBe('stop');
    expect(events.at(-1)?.reason).toBe('signal');
    expect(events.at(-1)?.signal).toBe('SIGTERM');
  });

  it.skipIf(process.platform === 'win32')(
    'повторный SIGINT во время drain — exit 130',
    async () => {
      const directory = await project({
        handlerBody: QUEUE_SLOW_WORKER,
        queue:
          "{ driver: 'sqlite', filename: './data/queue.sqlite', handler: './src/worker.mjs', " +
          'maxAttempts: 1, pollIntervalMs: 20, batchSize: 1, drainTimeoutMs: 10000 }',
      });
      enqueueQueueTask(directory, { name: 'slow', payload: {} });

      const cli = spawnQueue(directory, ['queue:work', '--json'], {
        QUEUE_TASK_LOG: join(directory, 'processed.log'),
      });

      await waitFor(() => cli.output().stdout.includes('"event":"task"'));

      cli.child.kill('SIGINT');
      await new Promise<void>((resolveDelay) => {
        setTimeout(resolveDelay, 200);
      });
      cli.child.kill('SIGINT');

      const closed = await cli.closed;

      expect(closed.code).toBe(130);
    },
  );
});
