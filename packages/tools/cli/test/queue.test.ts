import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../src/run.js';
import {
  createTempDir,
  enqueueQueueTask,
  QUEUE_ERROR_WORKER,
  queueFile,
  readSqlite,
  removeTempDirs,
  runIn,
  waitFor,
  writeQueueProject,
  withProcessEnv,
  type QueueProjectOptions,
} from './helpers.js';

afterEach(removeTempDirs);

async function project(options: QueueProjectOptions = {}): Promise<string> {
  const directory = await createTempDir('angarika-queue-');
  await writeQueueProject(directory, options);
  return directory;
}

interface QueueEvent {
  readonly event: 'start' | 'task' | 'done' | 'error' | 'stop';
  readonly workerId?: string;
  readonly task?: { readonly id: string; readonly name: string };
  readonly reason?: string;
  readonly signal?: string;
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

async function processedLog(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

describe('queue:work: конфиг и зависимости', () => {
  it('queue не настроен — exit 3 с примером конфига', async () => {
    const directory = await project({ queue: null });

    const result = await runIn(directory, ['queue:work', '--once']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('очередь не настроена');
    expect(result.stderr).toContain('queue: { driver: "sqlite"');
  });

  it('невалидный queue-конфиг — exit 3', async () => {
    const cases = [
      "{ driver: 'pg', filename: './data/q.sqlite', handler: './src/worker.mjs' }",
      "{ driver: 'sqlite', handler: './src/worker.mjs' }",
      "{ driver: 'sqlite', filename: './data/q.sqlite', handler: './src/worker.mjs', batchSize: 0 }",
    ];

    for (const queue of cases) {
      const directory = await project({ queue });
      const result = await runIn(directory, ['queue:work', '--once']);

      expect(result.code, queue).toBe(3);
    }

    const notObject = await project({ queue: "'custom'" });
    expect((await runIn(notObject, ['queue:work', '--once'])).code).toBe(3);
  });

  it('обработчик не найден — exit 3', async () => {
    const directory = await project({ handlerFile: false });

    const result = await runIn(directory, ['queue:work', '--once']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('обработчик не найден');
  });

  it('у обработчика нет handle/worker/default — exit 3', async () => {
    const directory = await project({ handlerBody: 'export const other = 1;\n' });

    const result = await runIn(directory, ['queue:work', '--once']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('handle(task)');
  });

  it('пакет @angarika/sqlite не установлен — exit 3', async () => {
    const directory = await project({ packages: false });

    const result = await runIn(directory, ['queue:work', '--once']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/sqlite');
    expect(result.stderr).toContain('Установите его как зависимость проекта');
  });

  it('пустой --queue — exit 2', async () => {
    const directory = await project();

    const result = await runIn(directory, ['queue:work', '--once', '--queue', '']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('--queue');
  });

  it('--dry-run показывает план и не создаёт БД', async () => {
    const directory = await project();

    const result = await runIn(directory, ['queue:work', '--once', '--json', '--dry-run']);
    const plan = JSON.parse(result.stdout) as {
      command: string;
      driver: string;
      filename: string;
      handler: string;
      queue: string;
      once: boolean;
    };

    expect(result.code).toBe(0);
    expect(plan).toMatchObject({
      command: 'queue:work',
      driver: 'sqlite',
      filename: 'data/queue.sqlite',
      handler: 'src/worker.mjs',
      queue: 'default',
      once: true,
    });
    expect(existsSync(queueFile(directory))).toBe(false);
  });
});

describe('queue:work: обработка задач (in-process)', () => {
  it('--once обрабатывает задачу и отдаёт JSON-события', async () => {
    const directory = await project();
    const log = join(directory, 'processed.log');
    enqueueQueueTask(directory, { name: 'demo', payload: { n: 1 } });

    const result = await withProcessEnv({ QUEUE_TASK_LOG: log }, () =>
      runIn(directory, ['queue:work', '--once', '--json']),
    );

    expect(result.code).toBe(0);

    const events = parseEvents(result.stdout);
    expect(events.map((event) => event.event)).toEqual(['start', 'task', 'done', 'stop']);
    expect(events[0]?.workerId).toBeTruthy();
    expect(events[1]?.task).toMatchObject({ name: 'demo' });
    expect(events[3]?.reason).toBe('drained');

    const processed = JSON.parse((await processedLog(log)).trim()) as {
      name: string;
      payload: unknown;
    };
    expect(processed.name).toBe('demo');
    expect(processed.payload).toEqual({ n: 1 });
  });

  it('--queue выбирает очередь', async () => {
    const directory = await project();
    const log = join(directory, 'processed.log');
    enqueueQueueTask(directory, { name: 'custom-task', queue: 'custom' });

    const result = await withProcessEnv({ QUEUE_TASK_LOG: log }, () =>
      runIn(directory, ['queue:work', '--once', '--queue', 'custom', '--json']),
    );

    expect(result.code).toBe(0);
    expect((await processedLog(log)).trim()).toContain('custom-task');
  });

  it('ошибка handler-а не валит процесс: onError → error-событие, exit 0', async () => {
    const directory = await project({ handlerBody: QUEUE_ERROR_WORKER });
    enqueueQueueTask(directory, { name: 'broken', payload: {} });

    const result = await runIn(directory, ['queue:work', '--once', '--json']);

    expect(result.code).toBe(0);

    const events = parseEvents(result.stdout);
    expect(events.map((event) => event.event)).toContain('error');
    expect(events.at(-1)?.event).toBe('stop');
    expect(deadCount(directory)).toBe(1);
  });

  it('SIGTERM-аборт: drain, stop, exit 0', async () => {
    const directory = await project();
    const controller = new AbortController();
    let stdout = '';
    let stderr = '';

    const pending = runCli(['queue:work', '--json'], {
      cwd: directory,
      color: false,
      signal: controller.signal,
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
    });

    await waitFor(() => stdout.includes('"event":"start"'));

    controller.abort();
    const code = await pending;

    expect(code).toBe(0);
    expect(stderr).toBe('');
    const events = parseEvents(stdout);
    expect(events.at(-1)?.event).toBe('stop');
    expect(events.at(-1)?.reason).toBe('signal');
  });
});

describe('queue:work: transport error', () => {
  it('reject consume → error/stop и exit 1', async () => {
    const directory = await project({ rejectConsume: true });

    const result = await runIn(directory, ['queue:work', '--once', '--json']);

    expect(result.code).toBe(1);
    const events = parseEvents(result.stdout);
    expect(events.some((event) => event.event === 'error')).toBe(true);
    expect(events.at(-1)?.event).toBe('stop');
    expect(events.at(-1)?.reason).toBe('error');
    expect(result.stderr).not.toContain('UnhandledPromiseRejection');
  });
});
