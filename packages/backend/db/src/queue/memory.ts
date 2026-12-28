import { assertQueuePayloadBytes } from './contract.js';
import type {
  QueueConsumer,
  QueueConsumeOptions,
  QueueHandler,
  QueuePort,
  QueueTask,
} from './contract.js';

interface InternalTask extends QueueTask {
  dueAt: number;
  seq: number;
}

export interface MemoryQueueOptions {
  /** Максимум ожидающих задач; при переполнении enqueue отклоняется. */
  maxSize?: number;
  /** Максимальный размер JSON-payload в байтах; undefined — без лимита. */
  maxPayloadBytes?: number;
}

/**
 * In-memory очередь: at-most-once, FIFO среди готовых задач.
 *
 * Отложенные задачи — одноразовый сдвиг по `delayMs`, не расписание.
 * Падение процесса теряет и in-flight, и отложенные задачи: это честная
 * семантика памяти, а не попытка изобразить at-least-once.
 */
export class MemoryQueue implements QueuePort {
  readonly #tasks: InternalTask[] = [];
  readonly #maxSize: number;
  readonly #maxPayloadBytes: number | undefined;
  #seq = 0;
  #id = 0;
  #closed = false;
  #consumer: { readonly done: Promise<void>; readonly stopRequested: boolean } | undefined;
  #wake: (() => void) | undefined;

  constructor(options: MemoryQueueOptions = {}) {
    const maxSize = options.maxSize ?? Number.POSITIVE_INFINITY;

    if (maxSize !== Number.POSITIVE_INFINITY && (!Number.isInteger(maxSize) || maxSize <= 0)) {
      throw new RangeError('Queue: maxSize должен быть положительным целым');
    }

    this.#maxSize = maxSize;
    const maxPayloadBytes = options.maxPayloadBytes;
    if (
      maxPayloadBytes !== undefined &&
      (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 0)
    ) {
      throw new RangeError('Queue: maxPayloadBytes должен быть неотрицательным целым');
    }
    this.#maxPayloadBytes = maxPayloadBytes;
  }

  enqueue(name: string, payload: unknown, options: { delayMs?: number } = {}): Promise<string> {
    if (this.#closed) {
      return Promise.reject(new Error('Queue: очередь закрыта'));
    }

    if (name === '') {
      return Promise.reject(new RangeError('Queue: name не должен быть пустым'));
    }

    if (this.#tasks.length >= this.#maxSize) {
      return Promise.reject(new Error(`Queue: переполнена (maxSize=${String(this.#maxSize)})`));
    }

    const delayMs = options.delayMs ?? 0;

    if (!Number.isFinite(delayMs) || delayMs < 0) {
      return Promise.reject(new RangeError('Queue: delayMs должен быть >= 0'));
    }

    if (this.#maxPayloadBytes !== undefined) {
      let serialized: unknown;
      try {
        serialized = JSON.stringify(payload);
      } catch (error) {
        return Promise.reject(
          new TypeError('Queue: payload должен быть JSON-совместимым', { cause: error }),
        );
      }
      if (typeof serialized !== 'string') {
        return Promise.reject(new TypeError('Queue: payload должен быть JSON-совместимым'));
      }
      try {
        assertQueuePayloadBytes(serialized, this.#maxPayloadBytes);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    const id = `task-${String(++this.#id)}`;
    this.#tasks.push({
      id,
      name,
      payload,
      attempts: 1,
      dueAt: Date.now() + delayMs,
      seq: ++this.#seq,
    });
    this.#tasks.sort((a, b) => a.dueAt - b.dueAt || a.seq - b.seq);
    this.#wake?.();

    return Promise.resolve(id);
  }

  openConsumer(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<QueueConsumer> {
    if (this.#consumer !== undefined) {
      return Promise.reject(new Error('Queue: у очереди уже есть потребитель'));
    }

    if (this.#closed) {
      return Promise.reject(new Error('Queue: очередь закрыта'));
    }

    const active = {
      done: Promise.resolve(),
      stopRequested: false,
    };

    // #run синхронно доходит до первого ожидания, поэтому active публикуется
    // до запуска: close()/stop() не могут разминуться с регистрацией.
    this.#consumer = active;
    active.done = this.#run(handler, options, active).finally(() => {
      if (this.#consumer === active) this.#consumer = undefined;
    });

    return Promise.resolve({
      done: active.done,
      stop: async () => {
        if (!active.stopRequested) {
          active.stopRequested = true;
          this.#wake?.();
        }
        await active.done;
      },
    });
  }

  async consume(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<void> {
    const consumer = await this.openConsumer(handler, options);
    return consumer.done;
  }

  async close(): Promise<void> {
    const consumer = this.#consumer;

    if (this.#closed) {
      await consumer?.done;
      return;
    }

    this.#closed = true;

    // Отложенные задачи не переживают close: ждать их — значит держать
    // процесс живым ради задачи, которую никто уже не гарантирует.
    const now = Date.now();
    for (let index = this.#tasks.length - 1; index >= 0; index -= 1) {
      const task = this.#tasks[index];
      if (task !== undefined && task.dueAt > now) this.#tasks.splice(index, 1);
    }

    this.#wake?.();
    await consumer?.done;
  }

  async #run(
    handler: QueueHandler,
    options: QueueConsumeOptions,
    active: { readonly stopRequested: boolean },
  ): Promise<void> {
    while (!active.stopRequested) {
      const task = await this.#next(active);

      if (task === undefined) return;

      try {
        await handler({ id: task.id, name: task.name, payload: task.payload, attempts: 1 });
      } catch (error) {
        // Задача уже взята: ретрая нет, ошибка — наружу через колбэк.
        options.onError?.(error, {
          id: task.id,
          name: task.name,
          payload: task.payload,
          attempts: 1,
        });
      }
    }
  }

  async #next(active: { readonly stopRequested: boolean }): Promise<InternalTask | undefined> {
    for (;;) {
      const task = this.#tasks[0];

      if (task === undefined) {
        if (this.#closed || active.stopRequested) return undefined;

        // Ждём enqueue или close; иначе потребитель завершился бы на пустой
        // очереди до первой задачи.
        await this.#wait();
        continue;
      }

      if (task.dueAt <= Date.now()) {
        this.#tasks.shift();
        return task;
      }

      // close уже выбросил будущие задачи, stop() оставляет их очереди.
      if (this.#closed || active.stopRequested) return undefined;

      await this.#sleep(task.dueAt - Date.now());
    }
  }

  #wait(): Promise<void> {
    return new Promise((resolve) => {
      this.#wake = () => {
        this.#wake = undefined;
        resolve();
      };
    });
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#wake = undefined;
        resolve();
      }, ms);

      this.#wake = () => {
        clearTimeout(timer);
        this.#wake = undefined;
        resolve();
      };
    });
  }
}

export function createMemoryQueue(options: MemoryQueueOptions = {}): QueuePort {
  return new MemoryQueue(options);
}
