import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliError, ConfigNotFoundError, ExitCode, errorMessage } from './errors.js';
import { fileExists } from './project.js';
import { importPackageModule, locateProjectPackage } from './packages.js';
import type { AngarikaQueueConfig, LoadedConfig } from './types.js';
import { displayPath, isRecord } from './util.js';

/** Пакет durable-очереди из зависимостей проекта (CLI его не тянет). */
export const QUEUE_PACKAGE = '@angarika/queue-sqlite';

/** Задача в терминах QueuePort: CLI не импортирует @angarika/core. */
export interface QueueTaskLike {
  readonly id: string;
  readonly name: string;
  readonly payload: unknown;
}

export type QueueHandlerLike = (task: QueueTaskLike) => unknown;

export interface QueueStatsLike {
  readonly queued: number;
  readonly reserved: number;
  readonly dead?: number;
}

export interface QueueConsumeOptionsLike {
  readonly onError?: (error: unknown, task: QueueTaskLike) => void;
}

/** Минимальная структурная форма QueuePort из @angarika/core. */
export interface QueuePortLike {
  consume(handler: QueueHandlerLike, options?: QueueConsumeOptionsLike): Promise<void>;
  close(): Promise<void>;
  stats?(): Promise<QueueStatsLike>;
}

export interface QueueSettings {
  /** Абсолютный путь к SQLite-файлу. */
  readonly filename: string;
  /** Абсолютный путь к модулю-обработчику. */
  readonly handlerPath: string;
  readonly queue: string;
  readonly visibilityTimeoutMs?: number;
  readonly maxAttempts?: number;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly drainTimeoutMs?: number;
}

function pathFromConfig(baseDir: string, path: string): string {
  return isAbsolute(path) ? path : resolve(baseDir, path);
}

/**
 * Настройки `queue:work` из конфига. Конфиг уже нормализован при загрузке;
 * здесь — пути от каталога конфига и friendly-ошибки exit 3.
 */
export function resolveQueueSettings(loaded: LoadedConfig, label: string): QueueSettings {
  const queue: AngarikaQueueConfig | undefined = loaded.config.queue;

  if (queue === undefined) {
    throw new ConfigNotFoundError(
      `${label}: очередь не настроена. Добавьте в angarika.config.ts ` +
        'queue: { driver: "sqlite", filename: "./data/queue.sqlite", ' +
        'handler: "./src/queue-worker.ts" }.',
    );
  }

  if (queue.filename === ':memory:') {
    throw new ConfigNotFoundError(
      `${label}: queue.filename ":memory:" не поддерживается @angarika/queue-sqlite — ` +
        'укажите файл, например "./data/queue.sqlite".',
    );
  }

  return {
    filename: pathFromConfig(loaded.dir, queue.filename),
    handlerPath: pathFromConfig(loaded.dir, queue.handler),
    queue: queue.queue ?? 'default',
    ...(queue.visibilityTimeoutMs === undefined
      ? {}
      : { visibilityTimeoutMs: queue.visibilityTimeoutMs }),
    ...(queue.maxAttempts === undefined ? {} : { maxAttempts: queue.maxAttempts }),
    ...(queue.pollIntervalMs === undefined ? {} : { pollIntervalMs: queue.pollIntervalMs }),
    ...(queue.batchSize === undefined ? {} : { batchSize: queue.batchSize }),
    ...(queue.drainTimeoutMs === undefined ? {} : { drainTimeoutMs: queue.drainTimeoutMs }),
  };
}

/** Каталог SQLite-файла создаётся до открытия очереди (fresh project). */
export async function ensureQueueDirectory(filename: string, label: string): Promise<void> {
  try {
    await mkdir(dirname(filename), { recursive: true });
  } catch (error) {
    throw new CliError(
      `${label}: не удалось создать каталог для ${filename}: ${errorMessage(error)}`,
      ExitCode.Error,
    );
  }
}

export interface LoadedQueuePackage {
  readonly factory: (options: SqliteQueueOptionsLike) => QueuePortLike;
  readonly version: string | null;
}

export interface SqliteQueueOptionsLike {
  readonly filename: string;
  readonly queue: string;
  readonly visibilityTimeoutMs?: number;
  readonly maxAttempts?: number;
  readonly pollIntervalMs?: number;
  readonly batchSize?: number;
  readonly drainTimeoutMs?: number;
}

/** Пакет `@angarika/queue-sqlite` из проекта; отсутствие/несовместимость — exit 3. */
export async function loadQueuePackage(
  fromDirs: readonly string[],
  label: string,
): Promise<LoadedQueuePackage> {
  const location = await locateProjectPackage(fromDirs, QUEUE_PACKAGE);

  if (location === null) {
    throw new ConfigNotFoundError(
      `${label}: пакет ${QUEUE_PACKAGE} не найден в проекте. Установите его: npm i ${QUEUE_PACKAGE}`,
    );
  }

  const imported = await importPackageModule(location.entries);
  if (imported.module === null) {
    throw new ConfigNotFoundError(
      `${label}: не удалось загрузить ${QUEUE_PACKAGE}` +
        (imported.error === null ? '' : `: ${imported.error}`),
    );
  }

  const factory = imported.module.createSqliteQueue;
  if (typeof factory !== 'function') {
    throw new ConfigNotFoundError(
      `${label}: ${QUEUE_PACKAGE} не экспортирует createSqliteQueue(). Проверьте версию пакета.`,
    );
  }

  return {
    factory: factory as (options: SqliteQueueOptionsLike) => QueuePortLike,
    version: location.version,
  };
}

function asHandler(value: unknown): QueueHandlerLike | null {
  if (typeof value === 'function') return value as QueueHandlerLike;

  if (isRecord(value) && typeof value.handle === 'function') {
    return (task: QueueTaskLike): unknown => (value.handle as (input: unknown) => unknown)(task);
  }

  return null;
}

/**
 * Модуль-обработчик: `handle(task)`, `worker` или `default` (функция либо
 * объект с методом handle). Любая проблема — exit 3, а не падение воркера.
 */
export async function loadQueueHandler(
  handlerPath: string,
  label: string,
  cwd: string,
): Promise<QueueHandlerLike> {
  if (!(await fileExists(handlerPath))) {
    throw new ConfigNotFoundError(
      `${label}: модуль-обработчик не найден: ${displayPath(handlerPath, cwd)}. ` +
        'Укажите queue.handler в angarika.config.ts.',
    );
  }

  let loaded: Record<string, unknown>;
  try {
    loaded = (await import(/* @vite-ignore */ pathToFileURL(handlerPath).href)) as Record<
      string,
      unknown
    >;
  } catch (error) {
    throw new ConfigNotFoundError(
      `${label}: не удалось загрузить обработчик ${displayPath(handlerPath, cwd)}: ` +
        errorMessage(error),
    );
  }

  const handler = asHandler(loaded.handle) ?? asHandler(loaded.worker) ?? asHandler(loaded.default);

  if (handler === null) {
    throw new ConfigNotFoundError(
      `${label}: ${displayPath(handlerPath, cwd)} должен экспортировать handle(task), ` +
        'worker или default (функцию либо объект с методом handle).',
    );
  }

  return handler;
}

/** Открытая очередь; ошибки конструктора — exit 1 (рантайм, а не конфиг). */
export function createQueuePort(
  queuePackage: LoadedQueuePackage,
  settings: QueueSettings,
  queueName: string,
  label: string,
  cwd: string,
): QueuePortLike {
  try {
    return queuePackage.factory({
      filename: settings.filename,
      queue: queueName,
      ...(settings.visibilityTimeoutMs === undefined
        ? {}
        : { visibilityTimeoutMs: settings.visibilityTimeoutMs }),
      ...(settings.maxAttempts === undefined ? {} : { maxAttempts: settings.maxAttempts }),
      ...(settings.pollIntervalMs === undefined ? {} : { pollIntervalMs: settings.pollIntervalMs }),
      ...(settings.batchSize === undefined ? {} : { batchSize: settings.batchSize }),
      ...(settings.drainTimeoutMs === undefined ? {} : { drainTimeoutMs: settings.drainTimeoutMs }),
    });
  } catch (error) {
    throw new CliError(
      `${label}: не удалось открыть очередь ${displayPath(settings.filename, cwd)}: ` +
        errorMessage(error),
      ExitCode.Error,
    );
  }
}

/** Уникальный id воркера для логов/событий: host-pid-random. */
export function createWorkerId(): string {
  return `${hostname()}-${String(process.pid)}-${randomUUID().slice(0, 8)}`;
}
