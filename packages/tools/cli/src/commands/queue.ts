import { ConfigNotFoundError, ExitCode, UsageError, errorMessage } from '../errors.js';
import { displayPath } from '../util.js';
import { defineCommand, type Command, type CommandContext } from '../types.js';
import { requireConfig } from './shared.js';
import {
  createQueuePort,
  createWorkerId,
  ensureQueueDirectory,
  loadQueueHandler,
  loadQueuePackage,
  resolveQueueSettings,
  type QueueHandlerLike,
  type QueuePortLike,
  type QueueTaskLike,
} from '../queue.js';

const LABEL = 'queue:work';
const DRAIN_POLL_MS = 50;
const QUEUE_PACKAGE_LABEL = 'пакете @angarika/queue-sqlite';

interface StopInfo {
  readonly reason: 'signal' | 'drained' | 'forced' | 'error';
  readonly signal: NodeJS.Signals | null;
  readonly durationMs: number;
}

interface StartInfo {
  readonly queue: string;
  readonly filename: string;
  readonly handler: string;
  readonly version: string | null;
}

interface WorkerSink {
  start(info: StartInfo): void;
  task(task: QueueTaskLike): void;
  done(task: QueueTaskLike, durationMs: number): void;
  error(error: unknown, task: QueueTaskLike | null): void;
  stop(info: StopInfo): void;
}

/**
 * Два режима вывода: JSON-события построчно в stdout (`--json`) либо
 * человеческие логи в stderr. В JSON-режиме stdout не смешивается с логами.
 */
function createSink(context: CommandContext, workerId: string): WorkerSink {
  const json = context.io.json;
  const emit = (payload: Record<string, unknown>): void => {
    if (json) context.io.out(JSON.stringify({ ...payload, workerId }));
  };
  const taskJson = (task: QueueTaskLike): Record<string, string> => ({
    id: task.id,
    name: task.name,
  });

  return {
    start(info: StartInfo): void {
      if (json) {
        emit({
          event: 'start',
          queue: info.queue,
          driver: 'sqlite',
          filename: info.filename,
          handler: info.handler,
          packageVersion: info.version,
        });
        return;
      }

      context.io.err(
        `${LABEL}: start worker=${workerId} queue=${info.queue} driver=sqlite ` +
          `file=${info.filename} handler=${info.handler}`,
      );
    },
    task(task: QueueTaskLike): void {
      if (json) {
        emit({ event: 'task', task: taskJson(task) });
        return;
      }

      context.io.err(`${LABEL}: task ${task.id} name=${task.name}`);
    },
    done(task: QueueTaskLike, durationMs: number): void {
      if (json) {
        emit({ event: 'done', task: taskJson(task), durationMs });
        return;
      }

      context.io.err(`${LABEL}: done ${task.id} in ${String(durationMs)}ms`);
    },
    error(error: unknown, task: QueueTaskLike | null): void {
      const message = errorMessage(error);

      if (json) {
        emit({
          event: 'error',
          ...(task === null ? {} : { task: taskJson(task) }),
          error: message,
        });
        return;
      }

      const subject = task === null ? 'worker' : `task=${task.id} name=${task.name}`;
      context.io.err(`${LABEL}: error ${subject}: ${message}`);
    },
    stop(info: StopInfo): void {
      if (json) {
        emit({
          event: 'stop',
          reason: info.reason,
          ...(info.signal === null ? {} : { signal: info.signal }),
          durationMs: info.durationMs,
        });
        return;
      }

      const signal = info.signal === null ? '' : ` signal=${info.signal}`;
      context.io.err(
        `${LABEL}: stop worker=${workerId} reason=${info.reason}${signal} ` +
          `in ${String(info.durationMs)}ms`,
      );
    },
  };
}

function parseQueueName(value: string | boolean | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new UsageError(`${LABEL}: --queue принимает непустое имя очереди`);
  }

  return value.trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolveSleep) => {
    setTimeout(resolveSleep, ms).unref();
  });
}

/**
 * `--once`: ждём, пока очередь опустеет (queued и reserved), и только тогда
 * закрываем её. Отложенные/retry-задачи считаются непустой очередью — это
 * осознанно: воркер не должен терять запланированную работу.
 */
async function waitForDrain(queue: QueuePortLike, shouldStop: () => boolean): Promise<boolean> {
  for (;;) {
    if (shouldStop()) return false;

    let snapshot;
    try {
      snapshot = await queue.stats?.();
    } catch (error) {
      if (shouldStop()) return false;
      throw error;
    }

    if (snapshot === undefined) {
      throw new ConfigNotFoundError(`${LABEL}: --once требует stats() в ${QUEUE_PACKAGE_LABEL}`);
    }

    if (shouldStop()) return false;
    if (snapshot.queued === 0 && snapshot.reserved === 0) return true;

    await sleep(DRAIN_POLL_MS);
  }
}

function runWorker(
  context: CommandContext,
  queue: QueuePortLike,
  handler: QueueHandlerLike,
  sink: WorkerSink,
  once: boolean,
): Promise<number> {
  return new Promise<number>((resolveRun) => {
    const startedAt = Date.now();
    let consumePromise: Promise<void> | null = null;
    let drainStarted = false;
    let stopRequested = false;
    let finished = false;
    let forcedLogged = false;
    let receivedSignal: NodeJS.Signals | null = null;

    const cleanup = (): void => {
      context.signal.removeEventListener('abort', onAbort);
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    };

    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      cleanup();
      resolveRun(code);
    };

    // Через функцию: TS иначе сужает `finished` до false после инициализации
    // и считает проверку мёртвой, хотя колбэки меняют значение.
    const isFinished = (): boolean => finished;

    const drain = async (reason: 'signal' | 'drained' | 'transport-error'): Promise<void> => {
      if (drainStarted) return;
      drainStarted = true;

      try {
        // Порядок важен: сначала close() (drain in-flight), затем дожидаемся
        // consumer-промиса. exit 0 — только после этого.
        await queue.close();
        if (consumePromise !== null) await consumePromise;
      } catch (error) {
        sink.error(error, null);
        sink.stop({
          reason: 'error',
          signal: receivedSignal,
          durationMs: Date.now() - startedAt,
        });
        finish(ExitCode.Error);
        return;
      }

      sink.stop({
        reason: reason === 'transport-error' ? 'error' : reason,
        signal: receivedSignal,
        durationMs: Date.now() - startedAt,
      });
      finish(reason === 'transport-error' ? ExitCode.Error : ExitCode.Ok);
    };

    const requestStop = (signal: NodeJS.Signals | null): void => {
      if (finished) return;

      if (stopRequested) {
        // Повторный сигнал: не ждём drain, выходим 130.
        if (!forcedLogged) {
          forcedLogged = true;
          sink.stop({
            reason: 'forced',
            signal,
            durationMs: Date.now() - startedAt,
          });
        }
        finish(ExitCode.Interrupted);
        return;
      }

      stopRequested = true;
      if (signal !== null) receivedSignal = signal;
      void drain('signal');
    };

    function onSigint(): void {
      requestStop('SIGINT');
    }

    function onSigterm(): void {
      requestStop('SIGTERM');
    }

    function onAbort(): void {
      // Дать отработать обработчику SIGINT/SIGTERM: он знает точный сигнал
      // и уже мог вызвать requestStop — тогда abort лишь дубль уведомления.
      setImmediate(() => {
        if (!stopRequested) requestStop(receivedSignal);
      });
    }

    context.signal.addEventListener('abort', onAbort, { once: true });
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);

    try {
      consumePromise = queue.consume(
        (task) => {
          sink.task(task);
          const taskStartedAt = Date.now();

          return (async (): Promise<void> => {
            await handler(task);
            sink.done(task, Date.now() - taskStartedAt);
          })();
        },
        {
          onError: (error, task) => {
            sink.error(error, task);
          },
        },
      );

      // Транспортная ошибка (BUSY после timeout, закрытая БД) не должна
      // становиться unhandled rejection: гасим consumer штатным stop.
      void consumePromise.catch((error: unknown) => {
        sink.error(error, null);
        void drain('transport-error');
      });
    } catch (error) {
      sink.error(error, null);
      sink.stop({
        reason: 'error',
        signal: receivedSignal,
        durationMs: Date.now() - startedAt,
      });
      finish(ExitCode.Error);
      return;
    }

    if (once) {
      void (async (): Promise<void> => {
        try {
          await waitForDrain(queue, () => drainStarted || finished);
          if (!isFinished()) void drain('drained');
        } catch (error) {
          sink.error(error, null);
          sink.stop({
            reason: 'error',
            signal: receivedSignal,
            durationMs: Date.now() - startedAt,
          });
          finish(ExitCode.Error);
        }
      })();
    }
  });
}

/**
 * `queue:work`: воркер durable-очереди. Конфиг и зависимости — exit 3;
 * ошибки handler-а уходят в onError и не валят процесс. `--once` забирает
 * доступные задачи и выходит, иначе работает до SIGINT/SIGTERM.
 */
export function createQueueWorkCommand(): Command {
  return defineCommand({
    name: LABEL,
    description: 'Обрабатывать задачи durable-очереди (@angarika/queue-sqlite)',
    requiresConfig: true,
    options: [
      {
        name: 'once',
        flags: ['--once'],
        type: 'boolean',
        description: 'Забрать доступные задачи и выйти',
      },
      {
        name: 'queue',
        flags: ['--queue'],
        type: 'string',
        description: 'Имя очереди (по умолчанию queue.queue из конфига)',
      },
    ],
    run: async (context) => {
      const config = requireConfig(context);
      const settings = resolveQueueSettings(config, LABEL);
      const queueName = parseQueueName(context.options.queue) ?? settings.queue;
      const handler = await loadQueueHandler(settings.handlerPath, LABEL, context.cwd);
      const fromDirs = [config.dir, context.cwd];
      const queuePackage = await loadQueuePackage(fromDirs, LABEL);
      const once = context.options.once === true;

      const filename = displayPath(settings.filename, context.cwd);
      const handlerPath = displayPath(settings.handlerPath, context.cwd);

      if (context.options['dry-run'] === true) {
        const plan = {
          command: LABEL,
          driver: 'sqlite',
          filename,
          handler: handlerPath,
          queue: queueName,
          once,
        };

        if (context.io.json) context.io.outJson(plan);
        else {
          context.io.out(
            `would run ${LABEL}: queue=${queueName} file=${filename} handler=${handlerPath}` +
              (once ? ' --once' : ''),
          );
        }

        return ExitCode.Ok;
      }

      await ensureQueueDirectory(settings.filename, LABEL);

      const queue = createQueuePort(queuePackage, settings, queueName, LABEL, context.cwd);

      if (once && typeof queue.stats !== 'function') {
        try {
          await queue.close();
        } catch {
          // Очередь уже сломана по контракту; важнее сообщить о версии пакета.
        }

        throw new ConfigNotFoundError(
          `${LABEL}: --once требует stats() в ${QUEUE_PACKAGE_LABEL}. ` +
            'Обновите @angarika/queue-sqlite.',
        );
      }

      const workerId = createWorkerId();
      const sink = createSink(context, workerId);

      sink.start({
        queue: queueName,
        filename,
        handler: handlerPath,
        version: queuePackage.version,
      });

      return runWorker(context, queue, handler, sink, once);
    },
  });
}
