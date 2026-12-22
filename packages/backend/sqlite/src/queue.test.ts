/* eslint-disable @typescript-eslint/no-deprecated -- тесты намеренно проверяют legacy consume() 1.x */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { QueueAckError, type QueueTask } from '@angarika/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CannotRequeueError,
  DlqNotFoundError,
  createQueue as createSqliteQueue,
  type SqliteQueue,
  type SqliteQueueOptions,
} from './queue.js';

let directory: string;
let counter = 0;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'angarika-queue-sqlite-'));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function databasePath(): string {
  counter += 1;
  return join(directory, `queue-${String(counter)}.db`);
}

interface Clock {
  readonly now: () => number;
  readonly current: () => number;
  readonly advance: (ms: number) => void;
}

function createClock(start = 1_700_000_000_000): Clock {
  let value = start;

  return {
    now: () => value,
    current: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) {
      throw new Error(`waitFor: ${label} не выполнено за ${String(timeoutMs)} мс`);
    }
    await pause(5);
  }
}

const opened: SqliteQueue[] = [];

function open(options: SqliteQueueOptions): SqliteQueue {
  const queue = createSqliteQueue({
    // Тесты не должны ждать реальные 100 мс/10 с из дефолтов.
    pollIntervalMs: 5,
    drainTimeoutMs: 100,
    ...options,
  });

  opened.push(queue);
  return queue;
}

afterEach(async () => {
  const queues = opened.splice(0);

  for (const queue of queues) {
    try {
      await queue.close();
    } catch {
      // Ошибку инициализации/закрытия уже показал сам тест.
    }
  }
});

function query<T>(filename: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(filename);

  try {
    return work(db);
  } finally {
    db.close();
  }
}

interface JobRow {
  readonly id: string;
  readonly queue: string;
  readonly name: string;
  readonly payload: string;
  readonly status: 'queued' | 'reserved';
  readonly attempts: number;
  readonly max_attempts: number;
  readonly available_at: number;
  readonly reserved_until: number | null;
  readonly reserved_by: string | null;
  readonly last_error: string | null;
}

function readJob(filename: string, id: string): JobRow | undefined {
  return query(filename, (db) => {
    return db.prepare('SELECT * FROM queue_jobs WHERE id = ?').get(id) as JobRow | undefined;
  });
}

interface DeadLetterRow {
  readonly id: string;
  readonly queue: string;
  readonly name: string;
  readonly attempts: number;
  readonly error: string | null;
  readonly failed_at: number;
}

function readDeadLetters(filename: string): readonly DeadLetterRow[] {
  return query(filename, (db) => {
    return db
      .prepare('SELECT * FROM queue_dead_letters ORDER BY failed_at, id')
      .all() as unknown as readonly DeadLetterRow[];
  });
}

describe('SqliteQueue: схема и миграция', () => {
  it('создаёт jobs/DLQ внутренней миграцией, включает WAL', async () => {
    const filename = databasePath();
    const queue = open({ filename });

    await queue.enqueue('payload', { nested: [1, 'two'] });
    expect(await queue.stats()).toEqual({ queued: 1, reserved: 0, dead: 0 });

    const schema = query(filename, (db) => {
      const tables = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all() as unknown as readonly { name: string }[]
      ).map((row) => row.name);
      const indexes = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'queue_%'")
          .all() as unknown as readonly { name: string }[]
      ).map((row) => row.name);
      const columns = (
        db.prepare('PRAGMA table_info(queue_jobs)').all() as unknown as readonly {
          name: string;
        }[]
      ).map((row) => row.name);
      const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      const migrations = (
        db
          .prepare('SELECT id FROM _angarika_migrations ORDER BY rowid')
          .all() as unknown as readonly { id: string }[]
      ).map((row) => row.id);

      return { tables, indexes, columns, journal: journal.journal_mode, migrations };
    });

    expect(schema.tables).toEqual(
      expect.arrayContaining(['_angarika_migrations', 'queue_dead_letters', 'queue_jobs']),
    );
    expect(schema.indexes).toEqual(
      expect.arrayContaining([
        'queue_jobs_claim',
        'queue_jobs_visibility',
        'queue_dead_letters_failed_at',
      ]),
    );
    expect(schema.columns).toEqual([
      'id',
      'queue',
      'name',
      'payload',
      'status',
      'attempts',
      'max_attempts',
      'available_at',
      'reserved_until',
      'reserved_by',
      'last_error',
      'created_at',
      'updated_at',
    ]);
    expect(schema.journal).toBe('wal');
    expect(schema.migrations).toEqual(['001_queue_schema']);
  });
});

describe('SqliteQueue: DLQ-инспекция', () => {
  it('dlqList отдаёт payload, attempts и reason последней доставки', async () => {
    const filename = databasePath();
    const clock = createClock();
    const queue = open({ filename, maxAttempts: 2, now: clock.now });
    const seen: number[] = [];

    await queue.enqueue('poison.task', { n: 1 });
    const done = queue.consume((task) => {
      seen.push(task.attempts ?? 0);
      throw new Error('boom');
    });

    await waitFor(
      async () => {
        clock.advance(1_000);
        return (await queue.stats()).dead === 1;
      },
      'задача попала в DLQ',
      5_000,
    );

    const page = await queue.dlqList();
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]).toMatchObject({
      name: 'poison.task',
      payload: { n: 1 },
      attempts: 2,
      reason: 'boom',
    });
    expect(page.entries[0]?.attempts).toBe(seen[seen.length - 1]);

    await queue.close();
    await done;
  });

  it('dlqList листает стабильно и отдаёт fallback reason для null-error', async () => {
    const filename = databasePath();
    const queue = open({ filename });
    await queue.stats();
    const db = new DatabaseSync(filename);
    const insert = db.prepare(`
      INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
      VALUES (?, 'default', ?, ?, ?, ?, ?)
    `);

    insert.run('dead-a', 'manual', 'not-json', 3, null, 100);
    insert.run('dead-b', 'manual', '{"ok":true}', 2, 'boom', 100);
    insert.run('dead-c', 'manual', '{"ok":true}', 1, 'boom', 200);
    db.close();

    const first = await queue.dlqList({ limit: 2 });
    expect(first.entries.map((entry) => entry.id)).toEqual(['dead-c', 'dead-b']);
    expect(first.entries[0]?.payload).toEqual({ ok: true });
    expect(first.entries[1]?.reason).toBe('boom');
    expect(first.nextCursor).toBeTypeOf('string');

    const cursor = first.nextCursor;
    if (cursor === undefined) throw new Error('nextCursor отсутствует');
    const second = await queue.dlqList({ limit: 2, cursor });
    expect(second.entries.map((entry) => entry.id)).toEqual(['dead-a']);
    expect(second.entries[0]?.payload).toBe('not-json');
    expect(second.entries[0]?.reason).toBe('visibility-timeout');
    expect(second.nextCursor).toBeUndefined();

    await expect(queue.dlqList({ limit: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(queue.dlqList({ cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(RangeError);

    await queue.close();
  });

  it('реальный expiry даёт канонический visibility-timeout', async () => {
    const filename = databasePath();
    const clock = createClock();
    const q1 = open({
      filename,
      maxAttempts: 1,
      visibilityTimeoutMs: 1_000,
      now: clock.now,
    });
    const q2 = open({ filename, now: clock.now });
    const gate = deferred();
    const started = deferred();

    await q1.enqueue('expires.task', { n: 1 });
    const consuming = q1.consume(async () => {
      started.resolve(undefined);
      await gate.promise;
    });

    await started.promise;
    clock.advance(2_000);
    const consuming2 = q2.consume(() => undefined);
    await waitFor(async () => (await q2.stats()).dead === 1, 'DLQ после expiry', 5_000);

    const page = await q2.dlqList();
    expect(page.entries[0]).toMatchObject({
      name: 'expires.task',
      attempts: 1,
      reason: 'visibility-timeout',
      payload: { n: 1 },
    });

    gate.resolve(undefined);
    await q1.close();
    await q2.close();
    await consuming;
    await consuming2;
  }, 20_000);

  it('expiry после ошибки handler-а: reason канонический, attempts=2', async () => {
    const filename = databasePath();
    const clock = createClock();
    const q1 = open({
      filename,
      maxAttempts: 2,
      visibilityTimeoutMs: 1_000,
      now: clock.now,
    });
    const q2 = open({ filename, now: clock.now });
    const gate = deferred();
    let calls = 0;

    await q1.enqueue('expires-after-error.task', { n: 2 });
    const consuming1 = q1.consume(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      await gate.promise;
    });

    for (let i = 0; i < 100 && calls < 2; i += 1) {
      clock.advance(1_000);
      await pause(10);
    }
    expect(calls).toBe(2);

    clock.advance(2_000);
    const consuming2 = q2.consume(() => undefined);
    await waitFor(async () => (await q2.stats()).dead === 1, 'DLQ после expiry', 5_000);

    const page = await q2.dlqList();
    expect(page.entries[0]).toMatchObject({
      name: 'expires-after-error.task',
      attempts: 2,
      reason: 'visibility-timeout',
      payload: { n: 2 },
    });

    gate.resolve(undefined);
    await q1.close();
    await q2.close();
    await consuming1;
    await consuming2;
  }, 20_000);
});

describe('SqliteQueue: dlqRequeue', () => {
  it('клонирует запись с новым id, оригинал остаётся; повторное падение даёт вторую DLQ', async () => {
    const filename = databasePath();
    const queue = open({ filename, maxAttempts: 1 });

    await queue.enqueue('poison.task', { n: 1 });
    const done = queue.consume(() => {
      throw new Error('boom');
    });
    await waitFor(async () => (await queue.stats()).dead === 1, 'первая DLQ', 5_000);

    const first = await queue.dlqList();
    const original = first.entries[0];
    if (original === undefined) throw new Error('нет DLQ-записи');
    const { taskId } = await queue.dlqRequeue(original.id);

    expect(taskId).not.toBe(original.id);
    await waitFor(async () => (await queue.stats()).dead === 2, 'вторая DLQ', 5_000);

    const all = await queue.dlqList();
    expect(all.entries.map((entry) => entry.id)).toContain(original.id);
    expect(all.entries).toHaveLength(2);

    const pageOne = await queue.dlqList({ limit: 1 });
    expect(pageOne.entries).toHaveLength(1);
    expect(pageOne.nextCursor).toBeTypeOf('string');
    const pageTwo = await queue.dlqList({
      limit: 1,
      cursor: pageOne.nextCursor ?? '',
    });
    expect(pageTwo.entries).toHaveLength(1);

    await queue.close();
    await done;
  }, 20_000);

  it('missing id → DlqNotFoundError, raw payload → CannotRequeueError', async () => {
    const filename = databasePath();
    const queue = open({ filename });
    await queue.stats();

    await expect(queue.dlqRequeue('missing')).rejects.toBeInstanceOf(DlqNotFoundError);

    const db = new DatabaseSync(filename);
    db.prepare(
      `
      INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
      VALUES ('raw', 'default', 'manual', 'not-json', 1, 'boom', 1)
    `,
    ).run();
    db.close();

    await expect(queue.dlqRequeue('raw')).rejects.toBeInstanceOf(CannotRequeueError);
    await expect(queue.dlqRequeue('raw')).rejects.toMatchObject({ code: 'raw_payload' });

    await queue.close();
  });
});

describe('SqliteQueue: claim и воркеры', () => {
  it('два воркера на одном файле не берут одну задачу', async () => {
    const filename = databasePath();
    const clock = createClock();
    const first = open({ filename, now: clock.now, batchSize: 5 });
    const second = open({ filename, now: clock.now, batchSize: 5 });
    const seen: string[] = [];

    const handler = async (task: QueueTask): Promise<void> => {
      seen.push(task.id);
      // Уступаем event loop, чтобы второй воркер успел вклиниться.
      await pause(1);
    };

    const firstDone = first.consume(handler);
    const secondDone = second.consume(handler);
    const ids: string[] = [];

    for (let index = 0; index < 20; index += 1) {
      ids.push(await first.enqueue(`job-${String(index)}`, { index }));
    }

    await waitFor(() => seen.length === ids.length, 'все задачи обработаны');

    expect(seen).toHaveLength(ids.length);
    expect(new Set(seen).size).toBe(ids.length);
    expect([...seen].sort()).toEqual([...ids].sort());
    await waitFor(async () => {
      const stats = await first.stats();
      return stats.queued === 0 && stats.reserved === 0 && stats.dead === 0;
    }, 'очередь пуста');

    await first.close();
    await second.close();
    await firstDone;
    await secondDone;
  });

  it('kill после reserve: задача возвращается после visibility timeout', async () => {
    const filename = databasePath();
    const clock = createClock();
    const gate = deferred();
    const started = deferred();
    const first = open({
      filename,
      now: clock.now,
      visibilityTimeoutMs: 1_000,
      drainTimeoutMs: 10,
    });
    const firstDone = first.consume(async () => {
      started.resolve(undefined);
      await gate.promise;
    });

    const id = await first.enqueue('slow', { n: 1 });
    await started.promise;
    expect(await first.stats()).toEqual({ queued: 0, reserved: 1, dead: 0 });

    const seen: string[] = [];
    const second = open({
      filename,
      now: clock.now,
      visibilityTimeoutMs: 1_000,
      drainTimeoutMs: 1_000,
    });
    const secondDone = second.consume((task) => {
      seen.push(task.id);
    });

    await pause(40);
    expect(seen).toEqual([]);

    clock.advance(1_001);
    await waitFor(() => seen.length === 1, 'вторая очередь забрала просроченную задачу');
    expect(seen).toEqual([id]);
    await waitFor(async () => (await second.stats()).reserved === 0, 'дубль подтверждён');

    gate.resolve(undefined);
    await first.close();
    await second.close();
    await firstDone;
    await secondDone;
  });

  it('ack просроченного воркера не отбирает задачу у нового владельца', async () => {
    const filename = databasePath();
    const clock = createClock();
    const gate = deferred();
    const started = deferred();
    const first = open({
      filename,
      now: clock.now,
      visibilityTimeoutMs: 1_000,
      drainTimeoutMs: 10,
    });
    const firstDone = first.consume(async () => {
      started.resolve(undefined);
      await gate.promise;
    });

    const id = await first.enqueue('takeover', { n: 1 });
    await started.promise;

    clock.advance(1_001);

    const seen: string[] = [];
    const second = open({ filename, now: clock.now, visibilityTimeoutMs: 1_000 });
    const secondDone = second.consume((task) => {
      seen.push(task.id);
      throw new Error('second owner failed');
    });

    await waitFor(() => seen.length === 1, 'задача доставлена повторно');
    await waitFor(
      () => readJob(filename, id)?.status === 'queued',
      'ошибка второго владельца вернула задачу в очередь',
    );

    // Первый воркер завершился после takeover: его ack не должен удалить
    // задачу, которую уже вернул в очередь второй владелец.
    gate.resolve(undefined);
    await first.close();
    await firstDone;

    expect(readJob(filename, id)).toMatchObject({ status: 'queued' });
    expect(await second.stats()).toEqual({ queued: 1, reserved: 0, dead: 0 });

    await second.close();
    await secondDone;
  });

  it('delayMs: задача не берётся до available_at', async () => {
    const filename = databasePath();
    const clock = createClock();
    const queue = open({ filename, now: clock.now });
    const tasks: QueueTask[] = [];
    const done = queue.consume((task) => {
      tasks.push(task);
    });

    const id = await queue.enqueue('later', { n: 1 }, { delayMs: 5_000 });

    await pause(40);
    expect(tasks).toEqual([]);
    expect(await queue.stats()).toEqual({ queued: 1, reserved: 0, dead: 0 });

    clock.advance(5_000);
    await waitFor(() => tasks.length === 1, 'задача созрела');
    expect(tasks[0]).toEqual({ id, name: 'later', payload: { n: 1 }, attempts: 1 });
    await waitFor(async () => (await queue.stats()).queued === 0, 'задача подтверждена');

    await queue.close();
    await done;
  });
});

describe('SqliteQueue: retry, DLQ и TTL', () => {
  it('ошибка → backoff → DLQ после maxAttempts', async () => {
    const filename = databasePath();
    const clock = createClock();
    const queue = open({
      filename,
      now: clock.now,
      maxAttempts: 2,
      visibilityTimeoutMs: 60_000,
    });
    const errors: string[] = [];
    let attempts = 0;
    const done = queue.consume(
      () => {
        attempts += 1;
        throw new Error('boom');
      },
      {
        onError: (error, task) => {
          errors.push(`${task.name}:${String(error)}`);
        },
      },
    );

    const id = await queue.enqueue('always-fails', { n: 1 });

    await waitFor(() => attempts === 1, 'первая попытка');
    await waitFor(async () => (await queue.stats()).queued === 1, 'nack вернул задачу');

    const afterFirst = readJob(filename, id);
    expect(afterFirst).toMatchObject({
      status: 'queued',
      attempts: 1,
      reserved_until: null,
      reserved_by: null,
      last_error: 'boom',
    });

    const delay = (afterFirst?.available_at ?? 0) - clock.current();
    expect(delay).toBeGreaterThanOrEqual(2_000);
    expect(delay).toBeLessThan(3_000);

    await pause(50);
    expect(attempts).toBe(1);

    clock.advance(3_000);
    await waitFor(() => attempts === 2, 'вторая попытка');
    await waitFor(async () => (await queue.stats()).dead === 1, 'задача ушла в DLQ');

    expect(await queue.stats()).toEqual({ queued: 0, reserved: 0, dead: 1 });
    expect(readJob(filename, id)).toBeUndefined();
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('always-fails');
    expect(errors[1]).toContain('always-fails');

    const dead = readDeadLetters(filename);
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({
      id,
      queue: 'default',
      name: 'always-fails',
      attempts: 2,
      error: 'boom',
    });

    await queue.close();
    await done;
  });

  it('TTL чистит DLQ при старте и не трогает queued', async () => {
    const filename = databasePath();
    const clock = createClock();
    const failedTtlMs = 60_000;
    const queue = open({
      filename,
      now: clock.now,
      maxAttempts: 1,
      failedTtlMs,
    });
    const done = queue.consume(() => {
      throw new Error('dead');
    });

    await queue.enqueue('dead', null);
    await waitFor(async () => (await queue.stats()).dead === 1, 'DLQ заполнена');
    const deadId = readDeadLetters(filename)[0]?.id;
    expect(deadId).toBeDefined();
    await queue.enqueue('alive', null, { delayMs: failedTtlMs * 2 });

    await queue.close();
    await done;

    clock.advance(failedTtlMs + 1);

    const restarted = open({ filename, now: clock.now, failedTtlMs });
    expect(await restarted.stats()).toEqual({ queued: 1, reserved: 0, dead: 0 });
    expect(readDeadLetters(filename)).toEqual([]);
    expect(readJob(filename, deadId ?? '')).toBeUndefined();

    await restarted.close();
  });

  it('stats считает queued/reserved/dead по своей очереди', async () => {
    const filename = databasePath();
    const clock = createClock();
    const gate = deferred();
    const started = deferred();
    const emails = open({ filename, now: clock.now, queue: 'emails' });
    const other = open({ filename, now: clock.now, queue: 'other' });
    const done = emails.consume(async () => {
      started.resolve(undefined);
      await gate.promise;
    });

    await emails.enqueue('mail', { to: 'user@example.com' });
    await other.enqueue('elsewhere', null);
    await started.promise;

    expect(await emails.stats()).toEqual({ queued: 0, reserved: 1, dead: 0 });
    expect(await other.stats()).toEqual({ queued: 1, reserved: 0, dead: 0 });

    gate.resolve(undefined);
    await waitFor(async () => (await emails.stats()).reserved === 0, 'emails обработана');

    await emails.close();
    await other.close();
    await done;
  });
});

describe('SqliteQueue: shutdown', () => {
  it('close ждёт in-flight, закрывает БД и идемпотентен', async () => {
    const filename = databasePath();
    const queue = open({ filename, drainTimeoutMs: 1_000 });
    const started = deferred();
    let finished = false;
    const done = queue.consume(async () => {
      started.resolve(undefined);
      await pause(20);
      finished = true;
    });

    const id = await queue.enqueue('ok', null);
    await started.promise;
    const closePromise = queue.close();

    expect(queue.close()).toBe(closePromise);
    await closePromise;

    expect(finished).toBe(true);
    expect(readJob(filename, id)).toBeUndefined();
    await done;

    await expect(queue.enqueue('x', null)).rejects.toThrow(/закрыта/u);
    await expect(queue.stats()).rejects.toThrow(/закрыта/u);
    await expect(queue.close()).resolves.toBeUndefined();
  });

  it('close после drainTimeout возвращает reserved с backoff; рестарт даёт дубль', async () => {
    const filename = databasePath();
    const clock = createClock();
    const gate = deferred();
    const started = deferred();
    const queue = open({ filename, now: clock.now, drainTimeoutMs: 10 });
    const executed: string[] = [];
    const done = queue.consume(async (task) => {
      executed.push(task.id);
      started.resolve(undefined);
      await gate.promise;
    });

    const id = await queue.enqueue('slow', { n: 1 });
    await started.promise;

    await queue.close();

    const released = readJob(filename, id);
    expect(released).toMatchObject({
      status: 'queued',
      attempts: 1,
      reserved_until: null,
      reserved_by: null,
    });

    const delay = (released?.available_at ?? 0) - clock.current();
    expect(delay).toBeGreaterThanOrEqual(2_000);
    expect(delay).toBeLessThan(3_000);

    // Handler завершается уже после close: ack — no-op, строка остаётся queued.
    gate.resolve(undefined);
    await done;
    expect(readJob(filename, id)?.status).toBe('queued');
    expect(executed).toEqual([id]);

    clock.advance(3_000);
    const seen: string[] = [];
    const restarted = open({ filename, now: clock.now });
    const restartedDone = restarted.consume((task) => {
      seen.push(task.id);
    });

    await waitFor(() => seen.length === 1, 'задача выполнена повторно после рестарта');
    expect(seen).toEqual([id]);
    await waitFor(async () => (await restarted.stats()).queued === 0, 'дубль подтверждён');

    await restarted.close();
    await restartedDone;
  });
});

describe('SqliteQueue: валидация', () => {
  it('принимает path как имя файла наравне с filename', async () => {
    const queue = createSqliteQueue({ path: databasePath() });
    try {
      const id = await queue.enqueue('path-job', { ok: true });
      expect(typeof id).toBe('string');
      await expect(queue.stats()).resolves.toMatchObject({ queued: 1 });
    } finally {
      await queue.close();
    }
  });

  it('отклоняет :memory: и невалидные числовые опции', () => {
    expect(() => createSqliteQueue({ filename: '' })).toThrow(RangeError);
    expect(() => createSqliteQueue({ filename: ':memory:' })).toThrow(RangeError);
    expect(() => createSqliteQueue({ path: ':memory:' })).toThrow(RangeError);
    expect(() => createSqliteQueue({ filename: databasePath(), queue: '' })).toThrow(RangeError);
    expect(() => createSqliteQueue({ filename: databasePath(), maxAttempts: 0 })).toThrow(
      RangeError,
    );
    expect(() => createSqliteQueue({ filename: databasePath(), batchSize: 1.5 })).toThrow(
      RangeError,
    );
    expect(() => createSqliteQueue({ filename: databasePath(), drainTimeoutMs: -1 })).toThrow(
      RangeError,
    );
    expect(() => createSqliteQueue({ filename: databasePath(), failedTtlMs: -1 })).toThrow(
      RangeError,
    );
    expect(() => createSqliteQueue({ filename: databasePath(), busyTimeoutMs: 1.5 })).toThrow(
      RangeError,
    );
  });

  it('payload должен быть JSON-совместимым', async () => {
    const queue = open({ filename: databasePath() });

    await expect(queue.enqueue('bad', undefined)).rejects.toThrow(TypeError);
    await expect(queue.enqueue('bad', 1n)).rejects.toThrow(TypeError);

    await queue.close();
  });
});

describe('SqliteQueue: SQLITE_BUSY', () => {
  it('BUSY на ack сообщается через onError, задача возвращается по visibility timeout и обрабатывается повторно', async () => {
    const filename = databasePath();
    const queue = open({
      filename,
      busyTimeoutMs: 10,
      pollIntervalMs: 5,
      visibilityTimeoutMs: 30,
      maxAttempts: 5,
    });
    const errors: unknown[] = [];
    let calls = 0;
    let lock: DatabaseSync | undefined;
    const consumer = await queue.openConsumer(
      () => {
        calls += 1;
        if (calls === 1) {
          lock = new DatabaseSync(filename);
          lock.exec('BEGIN IMMEDIATE');
        }
      },
      {
        onError: (error) => {
          errors.push(error);
        },
      },
    );
    const id = await queue.enqueue('busy-ack', { n: 1 });

    try {
      await waitFor(() => errors.length === 1, 'BUSY ack должен попасть в onError');
      expect(errors[0]).toBeInstanceOf(QueueAckError);
      const ackError = errors[0] as QueueAckError;
      expect(ackError.operation).toBe('ack');
      expect(String(ackError.cause)).toMatch(/SQLITE_BUSY|database is locked/i);
      expect(calls).toBe(1);

      lock?.exec('COMMIT');
      lock?.close();
      lock = undefined;

      await waitFor(() => calls >= 2, 'задача должна вернуться после visibility timeout');
      await waitFor(async () => (await queue.stats()).reserved === 0, 'повторный ack');
      expect(errors).toHaveLength(1);
      const dlq = await queue.dlqList();
      expect(dlq.entries.some((entry) => entry.id === id)).toBe(false);
    } finally {
      try {
        lock?.exec('ROLLBACK');
      } catch {
        // Соединение уже могло закрыться.
      }
      lock?.close();
      await consumer.stop();
      await queue.close();
    }
  });

  it('BUSY при BEGIN IMMEDIATE в nack сообщается через onError вместе с ошибкой handler-а', async () => {
    const filename = databasePath();
    const queue = open({
      filename,
      busyTimeoutMs: 10,
      pollIntervalMs: 5,
      visibilityTimeoutMs: 30,
      maxAttempts: 5,
    });
    const errors: unknown[] = [];
    let calls = 0;
    let lock: DatabaseSync | undefined;
    const consumer = await queue.openConsumer(
      () => {
        calls += 1;
        if (calls === 1) {
          lock = new DatabaseSync(filename);
          lock.exec('BEGIN IMMEDIATE');
          throw new Error('handler boom');
        }
      },
      {
        onError: (error) => {
          errors.push(error);
        },
      },
    );
    await queue.enqueue('busy-nack', { n: 1 });

    try {
      await waitFor(
        () => errors.some((error) => /SQLITE_BUSY|database is locked/i.test(String(error))),
        'BUSY nack должен попасть в onError',
      );
      expect(errors.some((error) => String(error).includes('handler boom'))).toBe(true);

      lock?.exec('COMMIT');
      lock?.close();
      lock = undefined;
      await waitFor(() => calls >= 2, 'задача должна вернуться после visibility timeout');
    } finally {
      try {
        lock?.exec('ROLLBACK');
      } catch {
        // Соединение уже могло закрыться.
      }
      lock?.close();
      await consumer.stop();
      await queue.close();
    }
  });

  it('BUSY на claim не роняет consumer и задача обрабатывается после освобождения', async () => {
    const filename = databasePath();
    const queue = open({ filename, busyTimeoutMs: 10, pollIntervalMs: 5 });
    const seen: string[] = [];
    const done = queue.consume((task) => {
      seen.push(task.id);
    });
    const id = await queue.enqueue('busy', { n: 1 });

    const lock = new DatabaseSync(filename);
    lock.exec('BEGIN IMMEDIATE');
    await pause(50);
    expect(seen).toEqual([]);
    lock.exec('COMMIT');
    lock.close();

    await waitFor(() => seen.length === 1, 'задача обработана после BUSY');
    expect(seen).toEqual([id]);
    await queue.close();
    await done;
  });

  it('BUSY при releaseReserved не превращает close в ошибку', async () => {
    const filename = databasePath();
    const queue = open({ filename, busyTimeoutMs: 10, drainTimeoutMs: 10 });
    const started = deferred();
    const gate = deferred();
    const done = queue.consume(async () => {
      started.resolve(undefined);
      await gate.promise;
    });
    await queue.enqueue('busy-close', { n: 1 });
    await started.promise;

    const lock = new DatabaseSync(filename);
    lock.exec('BEGIN IMMEDIATE');
    await expect(queue.close()).resolves.toBeUndefined();
    lock.exec('COMMIT');
    lock.close();

    gate.resolve(undefined);
    await done;
  });
});
