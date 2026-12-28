import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  DeadLetterQueuePort,
  QueueConsumer,
  QueueConsumeOptions,
  QueueHandler,
  QueueTask,
} from '@angarika/db';
import {
  assertQueuePayloadBytes,
  MigrationExecutionError,
  MigrationRunner,
  QueueAckError,
} from '@angarika/db';
import { createMigrationStore } from './migration-store.js';
import { queueSchemaMigration } from './queue-migrations.js';

const DEFAULT_QUEUE = 'default';
const DEFAULT_VISIBILITY_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;
const DEFAULT_FAILED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

/** Формула дизайна: min(base * 2^attempts + jitter, cap). */
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 60_000;

const DEAD_LETTER_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const EXPIRED_SWEEP_LIMIT = 100;

type Statement = ReturnType<DatabaseSync['prepare']>;

/** Строка `queue_jobs`, которую claim вернул как взятую в работу. */
interface ClaimedJob {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number;
}

interface ClaimRow {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number;
}

interface JobRow {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly last_error: string | null;
}

interface ReleaseRow {
  readonly id: string;
  readonly attempts: number;
}

interface DeadLetterRow {
  readonly id: string;
  readonly name: string;
  readonly payload: string;
  readonly attempts: number;
  readonly error: string | null;
  readonly failed_at: number;
}

interface Statements {
  readonly insertJob: Statement;
  readonly claim: Statement;
  readonly expired: Statement;
  readonly requeueExpired: Statement;
  readonly deleteExpired: Statement;
  readonly insertDead: Statement;
  readonly deleteById: Statement;
  readonly selectOwned: Statement;
  readonly retryOwned: Statement;
  readonly deleteOwned: Statement;
  readonly releaseSelect: Statement;
  readonly releaseUpdate: Statement;
  readonly cleanupDead: Statement;
  readonly countQueued: Statement;
  readonly countReserved: Statement;
  readonly countDead: Statement;
  readonly selectDeadPage: Statement;
  readonly selectDeadPageAfter: Statement;
  readonly selectDeadById: Statement;
}

interface SqliteQueueCommonOptions {
  /** Имя очереди в общем файле. По умолчанию `default`. */
  queue?: string;
  /** Фиксированное окно резервирования; heartbeat пока нет. */
  visibilityTimeoutMs?: number;
  /** Сколько claim-ов выдерживает задача до DLQ. */
  maxAttempts?: number;
  /** Пауза между пустыми claim-ами. */
  pollIntervalMs?: number;
  /** Сколько задач забирать за один claim и обрабатывать параллельно. */
  batchSize?: number;
  /** Сколько ждать in-flight задачи при close до release. */
  drainTimeoutMs?: number;
  /** Время жизни записи в DLQ. */
  failedTtlMs?: number;
  /** busy_timeout для второго процесса на том же файле. */
  busyTimeoutMs?: number;
  /** Источник времени для тестов и детерминированного восстановления. */
  now?: () => number;
  /** Максимальный размер JSON-payload в байтах; undefined — без лимита. */
  maxPayloadBytes?: number;
}

/**
 * Файл БД задаётся `path` — как у `createStorage`/`createMigrationStore`.
 * `filename` остаётся совместимым алиасом 2.0.
 */
export type SqliteQueueOptions = SqliteQueueCommonOptions &
  (
    | { readonly path: string; readonly filename?: string }
    | { readonly path?: string; readonly filename: string }
  );

export interface SqliteQueueStats {
  /** Задачи в `queued`, включая отложенные (`available_at` в будущем). */
  readonly queued: number;
  /** Задачи, взятые воркером и ещё не подтверждённые. */
  readonly reserved: number;
  /** Записи в dead-letter таблице. */
  readonly dead: number;
}

export interface DeadLetter {
  readonly id: string;
  readonly name: string;
  readonly payload: unknown;
  readonly attempts: number;
  /** Причина попадания в DLQ: ошибка handler-а или `visibility-timeout`. */
  readonly reason: string;
  readonly failedAt: number;
}

export interface DeadLetterPage {
  readonly entries: readonly DeadLetter[];
  readonly nextCursor?: string;
}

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

export interface DeadLetterListOptions {
  /** Размер страницы, 1..200; по умолчанию 50. */
  readonly limit?: number;
  /** Непрозрачный курсор из предыдущей страницы. */
  readonly cursor?: string;
}

/**
 * Инициализация схемы одного файла сериализуется внутри процесса.
 *
 * `SqliteMigrationStore.transaction` асинхронный, а `node:sqlite` синхронный:
 * два конкурентных `BEGIN IMMEDIATE` в одном потоке заблокировали бы event loop
 * до busy_timeout. Два воркера в разных процессах по-прежнему разводятся
 * блокировкой SQLite и `busy_timeout`.
 */
const initializations = new Map<string, Promise<void>>();

function initializeExclusively(filename: string, work: () => Promise<void>): Promise<void> {
  const previous = initializations.get(filename) ?? Promise.resolve();
  const next = previous.then(work);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );

  initializations.set(filename, tail);
  void tail.then(() => {
    if (initializations.get(filename) === tail) initializations.delete(filename);
  });

  return next;
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`Queue: ${name} должен быть положительным целым`);
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Queue: ${name} должен быть неотрицательным целым`);
  }
}

function backoffDelayMs(attempts: number): number {
  const exponent = Math.min(Math.max(attempts, 0), 20);
  const base = Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);

  if (base >= BACKOFF_CAP_MS) return BACKOFF_CAP_MS;

  const jitter = Math.floor(Math.random() * BACKOFF_BASE_MS);
  return Math.min(base + jitter, BACKOFF_CAP_MS);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? error.name : error.message;
  return String(error);
}

/** SQLITE_BUSY транзиентен: второй writer живёт, задача никуда не делась. */
function isBusyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'SQLITE_BUSY' || code === 'ERR_SQLITE_ERROR') {
    return /busy|locked/i.test(errorMessage(error));
  }
  return /SQLITE_BUSY|database is locked/i.test(errorMessage(error));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolveWait) => {
    setTimeout(resolveWait, ms);
  });
}

/**
 * `JSON.stringify` типизирован как `string`, но для `undefined`/функций
 * возвращает `undefined`, а для `BigInt`/циклов бросает.
 */
function serializePayload(payload: unknown): string | undefined {
  try {
    return JSON.stringify(payload);
  } catch (error) {
    throw new TypeError('Queue: payload должен быть JSON-совместимым', { cause: error });
  }
}

function prepareStatements(db: DatabaseSync): Statements {
  return {
    insertJob: db.prepare(`
      INSERT INTO queue_jobs (
        id, queue, name, payload, status, attempts, max_attempts,
        available_at, reserved_until, reserved_by, last_error,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, NULL, NULL, NULL, ?, ?)
    `),
    claim: db.prepare(`
      UPDATE queue_jobs
         SET status = 'reserved',
             attempts = attempts + 1,
             reserved_until = ?,
             reserved_by = ?,
             updated_at = ?
       WHERE id IN (
         SELECT id
           FROM queue_jobs
          WHERE queue = ? AND status = 'queued' AND available_at <= ?
          ORDER BY available_at, id
          LIMIT ?
       )
         AND status = 'queued'
      RETURNING id, name, payload, attempts
    `),
    expired: db.prepare(`
      SELECT id, name, payload, attempts, max_attempts, last_error
        FROM queue_jobs
       WHERE queue = ? AND status = 'reserved' AND reserved_until <= ?
       ORDER BY reserved_until, id
       LIMIT ?
    `),
    requeueExpired: db.prepare(`
      UPDATE queue_jobs
         SET status = 'queued',
             available_at = ?,
             reserved_until = NULL,
             reserved_by = NULL,
             updated_at = ?
       WHERE id = ? AND status = 'reserved' AND reserved_until <= ?
    `),
    deleteExpired: db.prepare(`
      DELETE FROM queue_jobs
       WHERE id = ? AND status = 'reserved'
    `),
    insertDead: db.prepare(`
      INSERT INTO queue_dead_letters (id, queue, name, payload, attempts, error, failed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    deleteById: db.prepare('DELETE FROM queue_jobs WHERE id = ?'),
    selectOwned: db.prepare(`
      SELECT id, name, payload, attempts, max_attempts, last_error
        FROM queue_jobs
       WHERE id = ? AND status = 'reserved' AND reserved_by = ?
    `),
    retryOwned: db.prepare(`
      UPDATE queue_jobs
         SET status = 'queued',
             available_at = ?,
             reserved_until = NULL,
             reserved_by = NULL,
             last_error = ?,
             updated_at = ?
       WHERE id = ? AND status = 'reserved' AND reserved_by = ?
    `),
    deleteOwned: db.prepare(`
      DELETE FROM queue_jobs
       WHERE id = ? AND status = 'reserved' AND reserved_by = ?
    `),
    releaseSelect: db.prepare(`
      SELECT id, attempts
        FROM queue_jobs
       WHERE queue = ? AND status = 'reserved' AND reserved_by = ?
    `),
    releaseUpdate: db.prepare(`
      UPDATE queue_jobs
         SET status = 'queued',
             available_at = ?,
             reserved_until = NULL,
             reserved_by = NULL,
             updated_at = ?
       WHERE id = ? AND status = 'reserved' AND reserved_by = ?
    `),
    cleanupDead: db.prepare('DELETE FROM queue_dead_letters WHERE failed_at <= ?'),
    countQueued: db.prepare(
      "SELECT COUNT(*) AS count FROM queue_jobs WHERE queue = ? AND status = 'queued'",
    ),
    countReserved: db.prepare(
      "SELECT COUNT(*) AS count FROM queue_jobs WHERE queue = ? AND status = 'reserved'",
    ),
    countDead: db.prepare('SELECT COUNT(*) AS count FROM queue_dead_letters WHERE queue = ?'),
    selectDeadPage: db.prepare(`
      SELECT id, name, payload, attempts, error, failed_at
        FROM queue_dead_letters
       WHERE queue = ?
       ORDER BY failed_at DESC, id DESC
       LIMIT ?
    `),
    selectDeadPageAfter: db.prepare(`
      SELECT id, name, payload, attempts, error, failed_at
        FROM queue_dead_letters
       WHERE queue = ?
         AND (failed_at < ? OR (failed_at = ? AND id < ?))
       ORDER BY failed_at DESC, id DESC
       LIMIT ?
    `),
    selectDeadById: db.prepare(`
      SELECT id, name, payload, attempts, error, failed_at
        FROM queue_dead_letters
       WHERE queue = ? AND id = ?
    `),
  };
}

function normalizeDeadLetterLimit(limit: number | undefined): number {
  if (limit === undefined) return 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError('dlqList: limit должен быть целым 1..200');
  }
  return limit;
}

function encodeDeadLetterCursor(failedAt: number, id: string): string {
  return Buffer.from(JSON.stringify({ failedAt, id }), 'utf8').toString('base64url');
}

function decodeDeadLetterCursor(cursor: string): { failedAt: number; id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'failedAt' in parsed &&
      'id' in parsed &&
      typeof parsed.failedAt === 'number' &&
      Number.isFinite(parsed.failedAt) &&
      typeof parsed.id === 'string'
    ) {
      return { failedAt: parsed.failedAt, id: parsed.id };
    }
  } catch {
    // Ниже — единая ошибка формата.
  }

  throw new RangeError('dlqList: неверный cursor');
}

function parseDeadLetterPayload(payload: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    return payload;
  }
}

function deadLetterReason(error: string | null): string {
  const reason = error?.trim() ?? '';
  if (reason === '' || /^visibility timeout:/i.test(reason)) return 'visibility-timeout';
  return reason;
}

/**
 * Durable `QueuePort` на `node:sqlite` для single-node.
 *
 * At-least-once: задача резервируется на `visibilityTimeoutMs`, успех удаляет
 * её, ошибка возвращает в очередь с backoff, после `maxAttempts` — в DLQ.
 * Падение процесса возвращает задачу по истечении окна; дубли возможны и
 * являются частью контракта — обработчик должен быть идемпотентным.
 */
export class SqliteQueue implements DeadLetterQueuePort {
  readonly deliveryGuarantee = 'at-least-once' as const;
  readonly deadLetterSupport = 'inspectable' as const;
  readonly #filename: string;
  readonly #queue: string;
  readonly #visibilityTimeoutMs: number;
  readonly #maxAttempts: number;
  readonly #pollIntervalMs: number;
  readonly #batchSize: number;
  readonly #drainTimeoutMs: number;
  readonly #failedTtlMs: number;
  readonly #busyTimeoutMs: number;
  readonly #maxPayloadBytes: number | undefined;
  readonly #now: () => number;
  readonly #consumerId = `queue-${String(process.pid)}-${randomUUID()}`;
  readonly #ready: Promise<void>;

  #db: DatabaseSync | null = null;
  #statements: Statements | undefined;
  #closing = false;
  #dbClosed = false;
  #consumer: { readonly done: Promise<void>; readonly stopRequested: boolean } | undefined;
  #closePromise: Promise<void> | undefined;
  #wake: (() => void) | undefined;
  #nextDeadCleanupAt = 0;

  constructor(options: SqliteQueueOptions) {
    const filename = options.path ?? options.filename;
    if (typeof filename !== 'string' || filename.trim() === '') {
      throw new RangeError('Queue: path (или filename) обязателен');
    }

    if (filename === ':memory:' || filename.startsWith('file::memory:')) {
      throw new RangeError(
        'Queue: :memory: не поддерживается — миграции и runtime используют разные соединения, ' +
          'укажите файл БД',
      );
    }

    const queue = options.queue ?? DEFAULT_QUEUE;
    if (typeof queue !== 'string' || queue === '') {
      throw new RangeError('Queue: queue не должен быть пустым');
    }

    const visibilityTimeoutMs = options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
    const failedTtlMs = options.failedTtlMs ?? DEFAULT_FAILED_TTL_MS;
    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    const maxPayloadBytes = options.maxPayloadBytes;

    assertPositiveInteger('visibilityTimeoutMs', visibilityTimeoutMs);
    assertPositiveInteger('maxAttempts', maxAttempts);
    assertPositiveInteger('pollIntervalMs', pollIntervalMs);
    assertPositiveInteger('batchSize', batchSize);
    assertNonNegativeInteger('drainTimeoutMs', drainTimeoutMs);
    assertNonNegativeInteger('failedTtlMs', failedTtlMs);
    assertNonNegativeInteger('busyTimeoutMs', busyTimeoutMs);
    if (
      maxPayloadBytes !== undefined &&
      (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 0)
    ) {
      throw new RangeError('Queue: maxPayloadBytes должен быть неотрицательным целым');
    }

    if (options.now !== undefined && typeof options.now !== 'function') {
      throw new TypeError('Queue: now должен быть функцией');
    }

    this.#filename = resolve(filename);
    this.#queue = queue;
    this.#visibilityTimeoutMs = visibilityTimeoutMs;
    this.#maxAttempts = maxAttempts;
    this.#pollIntervalMs = pollIntervalMs;
    this.#batchSize = batchSize;
    this.#drainTimeoutMs = drainTimeoutMs;
    this.#failedTtlMs = failedTtlMs;
    this.#busyTimeoutMs = busyTimeoutMs;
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

    if (this.#closing) throw new Error('Queue: очередь закрыта');
    if (typeof name !== 'string' || name === '') {
      throw new RangeError('Queue: name не должен быть пустым');
    }

    const delayMs = options.delayMs ?? 0;
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError('Queue: delayMs должен быть >= 0');
    }

    const serialized = serializePayload(payload);

    if (serialized === undefined) {
      throw new TypeError('Queue: payload должен быть JSON-совместимым');
    }
    assertQueuePayloadBytes(serialized, this.#maxPayloadBytes);

    const statements = this.#statements;
    if (statements === undefined) throw new Error('Queue: очередь закрыта');

    const now = this.#now();
    const id = randomUUID();

    statements.insertJob.run(
      id,
      this.#queue,
      name,
      serialized,
      this.#maxAttempts,
      now + delayMs,
      now,
      now,
    );

    return id;
  }

  async openConsumer(
    handler: QueueHandler,
    options: QueueConsumeOptions = {},
  ): Promise<QueueConsumer> {
    await this.#ready;

    if (this.#consumer !== undefined) {
      throw new Error('Queue: у очереди уже есть потребитель');
    }

    if (this.#closing) throw new Error('Queue: очередь закрыта');

    const active = {
      done: Promise.resolve(),
      stopRequested: false,
    };

    this.#consumer = active;
    active.done = this.#run(handler, options, active).finally(() => {
      if (this.#consumer === active) this.#consumer = undefined;
    });

    return {
      done: active.done,
      stop: async () => {
        if (!active.stopRequested) {
          active.stopRequested = true;
          this.#wake?.();
        }
        await active.done;
      },
    };
  }

  async consume(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<void> {
    const consumer = await this.openConsumer(handler, options);
    return consumer.done;
  }

  async stats(): Promise<SqliteQueueStats> {
    await this.#ready;

    if (this.#dbClosed || this.#statements === undefined) {
      throw new Error('Queue: очередь закрыта');
    }

    return {
      queued: this.#count(this.#statements.countQueued),
      reserved: this.#count(this.#statements.countReserved),
      dead: this.#count(this.#statements.countDead),
    };
  }

  async dlqList(options: DeadLetterListOptions = {}): Promise<DeadLetterPage> {
    await this.#ready;

    if (this.#dbClosed || this.#statements === undefined) {
      throw new Error('Queue: очередь закрыта');
    }

    const limit = normalizeDeadLetterLimit(options.limit);
    const cursor = options.cursor === undefined ? null : decodeDeadLetterCursor(options.cursor);
    const rows = (cursor === null
      ? this.#statements.selectDeadPage.all(this.#queue, limit + 1)
      : this.#statements.selectDeadPageAfter.all(
          this.#queue,
          cursor.failedAt,
          cursor.failedAt,
          cursor.id,
          limit + 1,
        )) as unknown as readonly DeadLetterRow[];

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const entries = pageRows.map((row) => ({
      id: row.id,
      name: row.name,
      payload: parseDeadLetterPayload(row.payload),
      attempts: row.attempts,
      reason: deadLetterReason(row.error),
      failedAt: row.failed_at,
    }));
    const last = entries[entries.length - 1];

    return hasMore && last !== undefined
      ? { entries, nextCursor: encodeDeadLetterCursor(last.failedAt, last.id) }
      : { entries };
  }

  /**
   * Клон DLQ-записи через обычный enqueue. Оригинал остаётся журналом.
   * Не идемпотентно: повторный вызов создаёт второй клон.
   */
  async dlqRequeue(id: string): Promise<{ taskId: string }> {
    await this.#ready;

    if (this.#dbClosed || this.#statements === undefined) {
      throw new Error('Queue: очередь закрыта');
    }

    const row = this.#statements.selectDeadById.get(this.#queue, id) as DeadLetterRow | undefined;
    if (row === undefined) throw new DlqNotFoundError(id);

    let payload: unknown;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      throw new CannotRequeueError(id);
    }

    const taskId = await this.enqueue(row.name, payload);
    return { taskId };
  }

  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise;

    this.#closing = true;
    this.#closePromise = this.#doClose();

    return this.#closePromise;
  }

  async #init(): Promise<void> {
    await initializeExclusively(this.#filename, async () => {
      const store = createMigrationStore({
        path: this.#filename,
        busyTimeoutMs: this.#busyTimeoutMs,
      });

      try {
        const runner = new MigrationRunner({
          store,
          migrations: [queueSchemaMigration],
          now: () => new Date(this.#now()),
        });
        await this.#migrateWithRetry(runner);
      } finally {
        store.close();
      }
    });

    const db = new DatabaseSync(this.#filename);

    try {
      // busy_timeout — до journal_mode: второй процесс может держать writer,
      // и PRAGMA не должен падать раньше, чем включён busy handler.
      db.exec(`PRAGMA busy_timeout = ${String(this.#busyTimeoutMs)}`);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');

      this.#db = db;
      this.#statements = prepareStatements(db);
      this.#cleanupDeadLetters(this.#now());
    } catch (error) {
      db.close();
      this.#db = null;
      this.#statements = undefined;
      throw error;
    }
  }

  /**
   * Два процесса на свежем файле могут одновременно увидеть пустую историю.
   * Второй после ожидания writer-а получает «table already exists» или
   * SQLITE_BUSY; к этому моменту первый уже закоммитил миграцию, поэтому
   * повторный прогон видит applied и завершается без изменений.
   */
  async #migrateWithRetry(runner: MigrationRunner): Promise<void> {
    const attempts = 3;

    for (let attempt = 0; ; attempt += 1) {
      try {
        await runner.migrate();
        return;
      } catch (error) {
        if (!(error instanceof MigrationExecutionError) || attempt >= attempts - 1) throw error;
        await wait(50 * 2 ** attempt);
      }
    }
  }

  async #doClose(): Promise<void> {
    try {
      await this.#ready;
    } catch (error) {
      this.#dbClosed = true;
      throw error;
    }

    this.#wake?.();

    const consumer = this.#consumer?.done;

    if (consumer === undefined) {
      this.#closeDatabase();
      return;
    }

    const drained = await this.#drain(consumer);

    if (drained) {
      this.#closeDatabase();
      return;
    }

    try {
      this.#releaseReserved(this.#now());
    } finally {
      this.#closeDatabase();
    }
  }

  #closeDatabase(): void {
    if (this.#dbClosed) return;

    const db = this.#db;
    this.#db = null;
    this.#statements = undefined;
    this.#dbClosed = true;
    db?.close();
  }

  async #drain(consumer: Promise<void>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<boolean>((resolveTimeout) => {
      timer = setTimeout(() => {
        resolveTimeout(false);
      }, this.#drainTimeoutMs);
    });
    const finished = consumer.then(
      () => true,
      () => true,
    );
    const drained = await Promise.race([finished, timeout]);

    if (timer !== undefined) clearTimeout(timer);

    return drained;
  }

  async #run(
    handler: QueueHandler,
    options: QueueConsumeOptions,
    active: { readonly stopRequested: boolean },
  ): Promise<void> {
    while (!this.#closing && !active.stopRequested) {
      let jobs: readonly ClaimedJob[];

      try {
        jobs = this.#claim(this.#now());
      } catch (error) {
        if (isBusyError(error)) {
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
      const failedTask: QueueTask = {
        id: job.id,
        name: job.name,
        payload: job.payload,
        attempts: job.attempts,
      };
      this.#nack(job, error, options, failedTask);
      this.#reportError(options, error, failedTask);
      return;
    }

    try {
      await handler(task);
    } catch (error) {
      // Решение о retry/DLQ принимается до onError: колбэк видит уже финальную
      // судьбу задачи, а не «может быть, повторят».
      this.#nack(job, error, options, task);
      this.#reportError(options, error, task);
      return;
    }

    this.#ack(job.id, options, task);
  }

  #reportError(options: QueueConsumeOptions, error: unknown, task: QueueTask): void {
    try {
      options.onError?.(error, task);
    } catch {
      // Ошибка колбэка не должна валить воркер: задача уже nack/DLQ.
    }
  }

  #ack(id: string, options: QueueConsumeOptions, task: QueueTask): void {
    if (this.#dbClosed || this.#statements === undefined) return;

    try {
      // Только свой резерв: после visibility takeover задача принадлежит
      // другому воркеру, и её нельзя удалять.
      this.#statements.deleteOwned.run(id, this.#consumerId);
    } catch (error) {
      if (!isBusyError(error)) throw error;
      // Задача осталась reserved и вернётся по visibility timeout. Это не
      // отменяет успешный handler, но onError обязан узнать о потере ack.
      this.#reportError(options, new QueueAckError('ack', task.id, error), task);
    }
  }

  #nack(job: ClaimedJob, error: unknown, options: QueueConsumeOptions, task: QueueTask): void {
    if (this.#dbClosed || this.#db === null || this.#statements === undefined) return;

    const db = this.#db;
    const now = this.#now();

    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (failure) {
      if (isBusyError(failure)) {
        // nack не записан: задача вернётся по visibility timeout. Сообщаем
        // вызывающему, чтобы потеря retry/DLQ-перехода не была молчаливой.
        this.#reportError(options, new QueueAckError('nack', task.id, failure), task);
        return;
      }
      throw failure;
    }

    try {
      const row = this.#statements.selectOwned.get(job.id, this.#consumerId) as JobRow | undefined;

      if (row !== undefined) {
        const message = errorMessage(error);

        if (row.attempts >= row.max_attempts) {
          this.#statements.insertDead.run(
            row.id,
            this.#queue,
            row.name,
            row.payload,
            row.attempts,
            message,
            now,
          );
          this.#statements.deleteOwned.run(row.id, this.#consumerId);
        } else {
          this.#statements.retryOwned.run(
            now + backoffDelayMs(row.attempts),
            message,
            now,
            row.id,
            this.#consumerId,
          );
        }
      }

      db.exec('COMMIT');
    } catch (failure) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Соединение могло откатиться само; исходная ошибка важнее.
      }
      if (isBusyError(failure)) {
        this.#reportError(options, new QueueAckError('nack', task.id, failure), task);
        return;
      }
      throw failure;
    }
  }

  #claim(now: number): readonly ClaimedJob[] {
    if (this.#dbClosed || this.#db === null || this.#statements === undefined) return [];

    const db = this.#db;

    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (isBusyError(error)) return [];
      throw error;
    }

    try {
      this.#expireReserved(now);
      this.#maybeCleanupDeadLetters(now);

      const rows = this.#statements.claim.all(
        now + this.#visibilityTimeoutMs,
        this.#consumerId,
        now,
        this.#queue,
        now,
        this.#batchSize,
      ) as unknown as readonly ClaimRow[];

      db.exec('COMMIT');

      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        payload: row.payload,
        attempts: row.attempts,
      }));
    } catch (failure) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Соединение могло откатиться само; исходная ошибка важнее.
      }
      throw failure;
    }
  }

  /** Просроченные reserved возвращаются в queued; исчерпавшие попытки — в DLQ. */
  #expireReserved(now: number): void {
    if (this.#statements === undefined) return;

    const rows = this.#statements.expired.all(
      this.#queue,
      now,
      EXPIRED_SWEEP_LIMIT,
    ) as unknown as readonly JobRow[];

    for (const row of rows) {
      if (row.attempts >= row.max_attempts) {
        this.#statements.insertDead.run(
          row.id,
          this.#queue,
          row.name,
          row.payload,
          row.attempts,
          // Каноническая причина: окно истекло, независимо от прошлой ошибки.
          'visibility-timeout',
          now,
        );
        this.#statements.deleteExpired.run(row.id);
      } else {
        this.#statements.requeueExpired.run(now, now, row.id, now);
      }
    }
  }

  #maybeCleanupDeadLetters(now: number): void {
    if (now < this.#nextDeadCleanupAt) return;
    this.#cleanupDeadLetters(now);
  }

  /** Startup-очистка и периодическая (раз в час по часам очереди). */
  #cleanupDeadLetters(now: number): void {
    this.#statements?.cleanupDead.run(now - this.#failedTtlMs);
    this.#nextDeadCleanupAt = now + DEAD_LETTER_CLEANUP_INTERVAL_MS;
  }

  /** Возвращает свои reserved в queued с backoff; вызывается только из close. */
  #releaseReserved(now: number): void {
    if (this.#dbClosed || this.#db === null || this.#statements === undefined) return;

    const db = this.#db;

    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      // Не успели release — задачи вернутся по reserved_until сами.
      if (isBusyError(error)) return;
      throw error;
    }

    try {
      const rows = this.#statements.releaseSelect.all(
        this.#queue,
        this.#consumerId,
      ) as unknown as readonly ReleaseRow[];

      for (const row of rows) {
        this.#statements.releaseUpdate.run(
          now + backoffDelayMs(row.attempts),
          now,
          row.id,
          this.#consumerId,
        );
      }

      db.exec('COMMIT');
    } catch (failure) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Соединение могло откатиться само; исходная ошибка важнее.
      }
      throw failure;
    }
  }

  #count(statement: Statement): number {
    const row = statement.get(this.#queue) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolveSleep) => {
      const timer = setTimeout(() => {
        this.#wake = undefined;
        resolveSleep();
      }, ms);

      this.#wake = () => {
        clearTimeout(timer);
        this.#wake = undefined;
        resolveSleep();
      };
    });
  }
}

export function createQueue(options: SqliteQueueOptions): SqliteQueue {
  return new SqliteQueue(options);
}
