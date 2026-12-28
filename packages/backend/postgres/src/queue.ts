import { randomUUID } from 'node:crypto';
import type {
  DeadLetter,
  DeadLetterListOptions,
  DeadLetterPage,
  DeadLetterQueuePort,
  QueueConsumeOptions,
  QueueConsumer,
  QueueHandler,
  QueueStats,
  QueueTask,
} from '@angarika/db';
import { assertQueuePayloadBytes, QueueAckError } from '@angarika/db';
import type { PostgresQueryable } from './storage.js';

const DEFAULT_QUEUE = 'default';
const DEFAULT_VISIBILITY_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;
const DEFAULT_FAILED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 60_000;

export interface PostgresQueueOptions {
  /** Имя очереди в общих таблицах. По умолчанию `default`. */
  queue?: string;
  visibilityTimeoutMs?: number;
  maxAttempts?: number;
  pollIntervalMs?: number;
  batchSize?: number;
  drainTimeoutMs?: number;
  failedTtlMs?: number;
  now?: () => number;
  /** Максимальный размер JSON-payload в байтах; undefined — без лимита. */
  maxPayloadBytes?: number;
}

export type PostgresQueueStats = QueueStats;

export class DlqNotFoundError extends Error {
  readonly code = 'dlq_not_found';
  constructor(id: string) {
    super(`dlqRequeue: запись ${id} не найдена или удалена по TTL`);
    this.name = 'DlqNotFoundError';
  }
}

export class CannotRequeueError extends Error {
  readonly code = 'raw_payload';
  constructor(id: string) {
    super(`dlqRequeue: payload записи ${id} не является JSON`);
    this.name = 'CannotRequeueError';
  }
}

interface ClaimedJob {
  id: string;
  name: string;
  payload: string;
  attempts: number;
}

interface JobRow {
  id: string;
  name: string;
  payload: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
}

interface DeadRow {
  id: string;
  name: string;
  payload: string;
  attempts: number;
  error: string | null;
  failed_at: number | string;
}

interface ConsumerState {
  done: Promise<void>;
  stopRequested: boolean;
}

function backoffDelayMs(attempts: number): number {
  const exponent = Math.min(Math.max(attempts, 0), 20);
  const base = Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);
  if (base >= BACKOFF_CAP_MS) return BACKOFF_CAP_MS;
  return Math.min(base + Math.floor(Math.random() * BACKOFF_BASE_MS), BACKOFF_CAP_MS);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? error.name : error.message;
  return String(error);
}

function normalizeInteger(
  name: string,
  value: number,
  options: { min: number; max?: number },
): number {
  if (
    !Number.isSafeInteger(value) ||
    value < options.min ||
    (options.max !== undefined && value > options.max)
  ) {
    throw new RangeError(`PostgresQueue: ${name} вне диапазона`);
  }
  return value;
}

function encodeCursor(failedAt: number, id: string): string {
  return Buffer.from(JSON.stringify({ failedAt, id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { failedAt: number; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      failedAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.failedAt !== 'number' ||
      !Number.isSafeInteger(parsed.failedAt) ||
      typeof parsed.id !== 'string'
    ) {
      throw new Error('bad');
    }
    return { failedAt: parsed.failedAt, id: parsed.id };
  } catch {
    throw new RangeError('dlqList: неверный cursor');
  }
}

function deadLetterReason(error: string | null | undefined): string {
  const reason = error?.trim() ?? '';
  if (reason === '' || /^visibility timeout:/iu.test(reason)) return 'visibility-timeout';
  return reason;
}

function isTransientError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? error.code : undefined;
  if (
    code === '40001' ||
    code === '40P01' ||
    code === '55P03' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '53300' ||
    code === '53400' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT'
  ) {
    return true;
  }
  return /connection|timeout|deadlock|locked/i.test(errorMessage(error));
}

function isDuplicateObject(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? error.code : undefined;
  return code === '42P07' || code === '42710' || code === '23505';
}

/**
 * `DeadLetterQueuePort` поверх PostgreSQL.
 *
 * Захват — один `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)`, поэтому
 * несколько процессов/потребителей не берут одну задачу. Время — bigint
 * миллисекунды, как у SQLite-адаптера; `now` можно подменить в тестах.
 */
export class PostgresQueue implements DeadLetterQueuePort {
  readonly deliveryGuarantee = 'at-least-once' as const;
  readonly deadLetterSupport = 'inspectable' as const;

  readonly #db: PostgresQueryable;
  readonly #queue: string;
  readonly #visibilityTimeoutMs: number;
  readonly #maxAttempts: number;
  readonly #pollIntervalMs: number;
  readonly #batchSize: number;
  readonly #drainTimeoutMs: number;
  readonly #failedTtlMs: number;
  readonly #maxPayloadBytes: number | undefined;
  readonly #now: () => number;
  readonly #consumerId = `queue-${String(process.pid)}-${randomUUID()}`;
  readonly #ready: Promise<void>;

  #consumer: ConsumerState | undefined;
  #closePromise: Promise<void> | undefined;
  #closed = false;
  #wake: (() => void) | undefined;

  constructor(db: PostgresQueryable, options: PostgresQueueOptions = {}) {
    const queue = options.queue ?? DEFAULT_QUEUE;
    if (typeof queue !== 'string' || queue === '') {
      throw new RangeError('PostgresQueue: queue не должен быть пустым');
    }

    this.#db = db;
    this.#queue = queue;
    this.#visibilityTimeoutMs = normalizeInteger(
      'visibilityTimeoutMs',
      options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS,
      { min: 1 },
    );
    this.#maxAttempts = normalizeInteger(
      'maxAttempts',
      options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
      {
        min: 1,
      },
    );
    this.#pollIntervalMs = normalizeInteger(
      'pollIntervalMs',
      options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      { min: 1 },
    );
    this.#batchSize = normalizeInteger('batchSize', options.batchSize ?? DEFAULT_BATCH_SIZE, {
      min: 1,
      max: 1000,
    });
    this.#drainTimeoutMs = normalizeInteger(
      'drainTimeoutMs',
      options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS,
      { min: 0 },
    );
    this.#failedTtlMs = normalizeInteger(
      'failedTtlMs',
      options.failedTtlMs ?? DEFAULT_FAILED_TTL_MS,
      {
        min: 0,
      },
    );
    const maxPayloadBytes = options.maxPayloadBytes;
    if (
      maxPayloadBytes !== undefined &&
      (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 0)
    ) {
      throw new RangeError('PostgresQueue: maxPayloadBytes должен быть неотрицательным целым');
    }
    this.#maxPayloadBytes = maxPayloadBytes;
    this.#now = options.now ?? (() => Date.now());
    this.#ready = this.#init();
    this.#ready.catch(() => undefined);
  }

  async enqueue(
    name: string,
    payload: unknown,
    options: { delayMs?: number } = {},
  ): Promise<string> {
    await this.#ready;
    if (this.#closed) throw new Error('Queue: очередь закрыта');
    if (typeof name !== 'string' || name === '') {
      throw new RangeError('Queue: name не должен быть пустым');
    }

    const delayMs = options.delayMs ?? 0;
    if (!Number.isSafeInteger(delayMs) || delayMs < 0) {
      throw new RangeError('Queue: delayMs должен быть >= 0');
    }

    const serialized = JSON.stringify(payload) as string | undefined;
    if (serialized === undefined)
      throw new TypeError('Queue: payload должен быть JSON-совместимым');
    assertQueuePayloadBytes(serialized, this.#maxPayloadBytes);

    const now = this.#clock();
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO queue_jobs
         (id, queue, name, payload, status, attempts, max_attempts, available_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'queued', 0, $5, $6, $7, $7)`,
      [id, this.#queue, name, serialized, this.#maxAttempts, now + delayMs, now],
    );
    return id;
  }

  async openConsumer(
    handler: QueueHandler,
    options: QueueConsumeOptions = {},
  ): Promise<QueueConsumer> {
    await this.#ready;
    if (this.#closed) throw new Error('Queue: очередь закрыта');
    if (this.#consumer !== undefined) throw new Error('Queue: у очереди уже есть потребитель');

    const state: ConsumerState = { done: Promise.resolve(), stopRequested: false };
    this.#consumer = state;
    state.done = this.#run(handler, options, state).finally(() => {
      if (this.#consumer === state) this.#consumer = undefined;
    });

    return {
      done: state.done,
      stop: async () => {
        if (!state.stopRequested) {
          state.stopRequested = true;
          this.#wake?.();
        }
        await state.done;
      },
    };
  }

  async consume(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<void> {
    const consumer = await this.openConsumer(handler, options);
    return consumer.done;
  }

  async stats(): Promise<PostgresQueueStats> {
    await this.#ready;
    if (this.#closed) throw new Error('Queue: очередь закрыта');
    await this.#cleanupDead();
    const result = await this.#db.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'queued') AS queued,
         COUNT(*) FILTER (WHERE status = 'reserved') AS reserved
       FROM queue_jobs WHERE queue = $1`,
      [this.#queue],
    );
    const dead = await this.#db.query(
      'SELECT COUNT(*)::int AS dead FROM queue_dead_letters WHERE queue = $1',
      [this.#queue],
    );
    const row = result.rows[0] ?? {};
    return {
      queued: Number(row.queued ?? 0),
      reserved: Number(row.reserved ?? 0),
      dead: Number(dead.rows[0]?.dead ?? 0),
    };
  }

  async dlqList(options: DeadLetterListOptions = {}): Promise<DeadLetterPage> {
    await this.#ready;
    if (this.#closed) throw new Error('Queue: очередь закрыта');
    await this.#cleanupDead();

    const limit =
      options.limit === undefined
        ? 50
        : normalizeInteger('limit', options.limit, { min: 1, max: 200 });
    const args: unknown[] = [this.#queue];
    let after = '';
    if (options.cursor !== undefined) {
      const cursor = decodeCursor(options.cursor);
      args.push(cursor.failedAt, cursor.failedAt, cursor.id);
      after = 'AND (failed_at < $2 OR (failed_at = $3 AND id < $4))';
    }
    args.push(limit + 1);
    const result = await this.#db.query(
      `SELECT id, name, payload, attempts, error, failed_at
       FROM queue_dead_letters
       WHERE queue = $1 ${after}
       ORDER BY failed_at DESC, id DESC
       LIMIT $${String(args.length)}`,
      args,
    );

    const rows = result.rows as unknown as DeadRow[];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const entries: DeadLetter[] = pageRows.map((row) => {
      const failedAt = Number(row.failed_at);
      if (!Number.isSafeInteger(failedAt)) {
        throw new TypeError('PostgresQueue: failed_at не является целым числом');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload) as unknown;
      } catch {
        payload = row.payload;
      }
      return {
        id: row.id,
        name: row.name,
        payload,
        attempts: row.attempts,
        reason: deadLetterReason(row.error),
        failedAt,
      };
    });
    const last = entries[entries.length - 1];
    return hasMore && last !== undefined
      ? { entries, nextCursor: encodeCursor(last.failedAt, last.id) }
      : { entries };
  }

  async dlqRequeue(id: string): Promise<{ taskId: string }> {
    await this.#ready;
    if (this.#closed) throw new Error('Queue: очередь закрыта');

    const result = await this.#db.query(
      'SELECT name, payload FROM queue_dead_letters WHERE queue = $1 AND id = $2',
      [this.#queue, id],
    );
    const row = result.rows[0];
    if (row === undefined) throw new DlqNotFoundError(id);

    let payload: unknown;
    try {
      payload = JSON.parse(String(row.payload));
    } catch {
      throw new CannotRequeueError(id);
    }
    const taskId = await this.enqueue(String(row.name), payload);
    return { taskId };
  }

  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise;
    this.#closed = true;
    this.#wake?.();
    this.#closePromise = this.#doClose();
    return this.#closePromise;
  }

  async #doClose(): Promise<void> {
    const consumer = this.#consumer?.done;
    if (consumer === undefined) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, this.#drainTimeoutMs);
      timer.unref();
    });
    const finished = consumer.then(
      () => true,
      () => true,
    );
    const drained = await Promise.race([finished, timeout]);
    if (timer !== undefined) clearTimeout(timer);

    // Только если handler не успел: задачи вернутся с backoff. Успешный
    // ack/nack, дошедший после close, всё равно записывается (reserved_by).
    if (!drained) await this.#releaseReserved();
  }

  async #init(): Promise<void> {
    await this.#ddl(`
      CREATE TABLE IF NOT EXISTS queue_jobs (
        id TEXT PRIMARY KEY,
        queue TEXT NOT NULL,
        name TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'reserved')),
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL,
        available_at BIGINT NOT NULL,
        reserved_until BIGINT,
        reserved_by TEXT,
        last_error TEXT,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )
    `);
    await this.#ddl(`
      CREATE INDEX IF NOT EXISTS queue_jobs_claim
        ON queue_jobs(queue, status, available_at)
    `);
    await this.#ddl(`
      CREATE INDEX IF NOT EXISTS queue_jobs_visibility
        ON queue_jobs(status, reserved_until)
    `);
    await this.#ddl(`
      CREATE TABLE IF NOT EXISTS queue_dead_letters (
        id TEXT PRIMARY KEY,
        queue TEXT NOT NULL,
        name TEXT NOT NULL,
        payload TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        error TEXT,
        failed_at BIGINT NOT NULL
      )
    `);
    await this.#ddl(`
      CREATE INDEX IF NOT EXISTS queue_dead_letters_failed_at
        ON queue_dead_letters(failed_at)
    `);
    await this.#cleanupDead();
  }

  /**
   * `CREATE ... IF NOT EXISTS` в PostgreSQL не атомарен: два воркера на пустой
   * БД могут получить duplicate key в pg_type/pg_class. Ретраим только такие
   * ошибки, остальные пробрасываем.
   */
  async #ddl(sql: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.#db.query(sql);
        return;
      } catch (error) {
        if (attempt >= 4 || !isDuplicateObject(error)) throw error;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 10 * (attempt + 1));
        });
      }
    }
  }

  async #run(
    handler: QueueHandler,
    options: QueueConsumeOptions,
    state: ConsumerState,
  ): Promise<void> {
    while (!this.#closed && !state.stopRequested) {
      let jobs: readonly ClaimedJob[];
      try {
        jobs = await this.#claim();
      } catch (error) {
        if (isTransientError(error)) {
          await this.#sleep(this.#pollIntervalMs);
          continue;
        }
        throw error;
      }

      if (jobs.length === 0) {
        await this.#sleep(this.#pollIntervalMs);
        continue;
      }

      await Promise.all(jobs.map((job) => this.#process(job, handler, options)));
    }
  }

  async #process(
    job: ClaimedJob,
    handler: QueueHandler,
    options: QueueConsumeOptions,
  ): Promise<void> {
    let task: QueueTask;
    try {
      task = {
        id: job.id,
        name: job.name,
        payload: JSON.parse(job.payload) as unknown,
        attempts: job.attempts,
      };
    } catch (error) {
      await this.#nack(job, error, options, {
        id: job.id,
        name: job.name,
        payload: job.payload,
        attempts: job.attempts,
      });
      this.#reportError(options, error, {
        id: job.id,
        name: job.name,
        payload: job.payload,
        attempts: job.attempts,
      });
      return;
    }

    try {
      await handler(task);
    } catch (error) {
      await this.#nack(job, error, options, task);
      this.#reportError(options, error, task);
      return;
    }
    await this.#ack(job.id, options, task);
  }

  async #ack(id: string, options: QueueConsumeOptions, task: QueueTask): Promise<void> {
    try {
      await this.#db.query('DELETE FROM queue_jobs WHERE id = $1 AND reserved_by = $2', [
        id,
        this.#consumerId,
      ]);
    } catch (error) {
      this.#reportError(options, new QueueAckError('ack', id, error), task);
    }
  }

  async #nack(
    job: ClaimedJob,
    error: unknown,
    options: QueueConsumeOptions,
    task: QueueTask,
  ): Promise<void> {
    const now = this.#clock();
    const message = errorMessage(error);

    try {
      // Перевод в DLQ — один оператор: DELETE и INSERT не могут разойтись
      // с ack другого потребителя. Отдельные INSERT + DELETE оставляли
      // «мёртвую» запись после успешного ack (гонка M-1).
      const moved = await this.#db.query(
        `WITH moved AS (
           DELETE FROM queue_jobs
           WHERE id = $1 AND reserved_by = $2 AND attempts >= max_attempts
           RETURNING id, queue, name, payload, attempts
         )
         INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
         SELECT id, queue, name, payload, attempts, $3, $4 FROM moved
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [job.id, this.#consumerId, message, now],
      );
      if (moved.rows.length > 0) return;

      const result = await this.#db.query(
        `SELECT attempts
         FROM queue_jobs WHERE id = $1 AND reserved_by = $2`,
        [job.id, this.#consumerId],
      );
      const row = result.rows[0] as unknown as JobRow | undefined;
      if (row === undefined) return;

      await this.#db.query(
        `UPDATE queue_jobs
         SET status = 'queued', reserved_until = NULL, reserved_by = NULL,
             available_at = $1, last_error = $2, updated_at = $3
         WHERE id = $4 AND reserved_by = $5 AND attempts < max_attempts`,
        [now + backoffDelayMs(row.attempts), message, now, job.id, this.#consumerId],
      );
    } catch (failure) {
      this.#reportError(options, new QueueAckError('nack', task.id, failure), task);
    }
  }

  async #claim(): Promise<readonly ClaimedJob[]> {
    const now = this.#clock();
    const db = this.#db;
    // Истёкшие задачи с исчерпанными попытками переносим в DLQ одним
    // оператором. Раньше INSERT и DELETE были разными запросами: ack успевал
    // удалить задачу между ними, и в DLQ оставалась ложная запись.
    await db.query(
      `WITH expired AS (
         DELETE FROM queue_jobs
         WHERE queue = $1 AND status = 'reserved' AND reserved_until <= $2
           AND attempts >= max_attempts
         RETURNING id, queue, name, payload, attempts
       )
       INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
       SELECT id, queue, name, payload, attempts, 'visibility-timeout', $2 FROM expired
       ON CONFLICT (id) DO NOTHING`,
      [this.#queue, now],
    );
    await db.query(
      `UPDATE queue_jobs
         SET status = 'queued', reserved_until = NULL, reserved_by = NULL,
             available_at = $2, updated_at = $2
         WHERE queue = $1 AND status = 'reserved' AND reserved_until <= $2
           AND attempts < max_attempts`,
      [this.#queue, now],
    );
    await this.#cleanupDead();

    const result = await db.query(
      `WITH candidate AS (
           SELECT id FROM queue_jobs
           WHERE queue = $1 AND status = 'queued' AND available_at <= $2
           ORDER BY available_at, created_at
           LIMIT $3
           FOR UPDATE SKIP LOCKED
         )
         UPDATE queue_jobs job
         SET status = 'reserved', reserved_until = $4, reserved_by = $5,
             attempts = job.attempts + 1, updated_at = $2
         FROM candidate
         WHERE job.id = candidate.id
         RETURNING job.id, job.name, job.payload, job.attempts`,
      [this.#queue, now, this.#batchSize, now + this.#visibilityTimeoutMs, this.#consumerId],
    );

    return result.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      payload: String(row.payload),
      attempts: Number(row.attempts),
    }));
  }

  async #cleanupDead(): Promise<void> {
    await this.#db.query('DELETE FROM queue_dead_letters WHERE queue = $1 AND failed_at <= $2', [
      this.#queue,
      this.#clock() - this.#failedTtlMs,
    ]);
  }

  async #releaseReserved(): Promise<void> {
    try {
      const rows = await this.#db.query(
        `SELECT id, attempts FROM queue_jobs
         WHERE queue = $1 AND reserved_by = $2`,
        [this.#queue, this.#consumerId],
      );
      const now = this.#clock();
      for (const row of rows.rows) {
        const attempts = Number(row.attempts);
        await this.#db.query(
          `UPDATE queue_jobs
           SET status = 'queued', reserved_until = NULL, reserved_by = NULL,
               available_at = $1, updated_at = $2
           WHERE id = $3 AND reserved_by = $4`,
          [now + backoffDelayMs(attempts), now, String(row.id), this.#consumerId],
        );
      }
    } catch {
      // Задачи вернутся по visibility timeout.
    }
  }

  #reportError(options: QueueConsumeOptions, error: unknown, task: QueueTask): void {
    try {
      options.onError?.(error, task);
    } catch {
      // Колбэк не должен валить воркер.
    }
  }

  #clock(): number {
    const now = this.#now();
    if (!Number.isSafeInteger(now)) {
      throw new RangeError('PostgresQueue: now() должен возвращать целые миллисекунды');
    }
    return now;
  }

  async #sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.#wake = undefined;
  }
}

export function createPostgresQueue(
  db: PostgresQueryable,
  options: PostgresQueueOptions = {},
): PostgresQueue {
  return new PostgresQueue(db, options);
}
