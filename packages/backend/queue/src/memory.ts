import type { QueueConsumeOptions, QueueHandler, QueuePort, QueueTask } from '@angarika/core';

interface InternalTask extends QueueTask {
  dueAt: number;
  seq: number;
}

export interface MemoryQueueOptions {
  /** Максимум ожидающих задач; при переполнении enqueue отклоняется. */
  maxSize?: number;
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
  #seq = 0;
  #id = 0;
  #closed = false;
  #consumerStarted = false;
  #consumerDone: Promise<void> | undefined;
  #wake: (() => void) | undefined;

  constructor(options: MemoryQueueOptions = {}) {
    const maxSize = options.maxSize ?? Number.POSITIVE_INFINITY;

    if (maxSize !== Number.POSITIVE_INFINITY && (!Number.isInteger(maxSize) || maxSize <= 0)) {
      throw new RangeError('Queue: maxSize должен быть положительным целым');
    }

    this.#maxSize = maxSize;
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

  consume(handler: QueueHandler, options: QueueConsumeOptions = {}): Promise<void> {
    if (this.#consumerStarted) {
      return Promise.reject(new Error('Queue: у очереди уже есть потребитель'));
    }

    if (this.#closed) {
      return Promise.reject(new Error('Queue: очередь закрыта'));
    }

    this.#consumerStarted = true;
    this.#consumerDone = this.#run(handler, options);

    return this.#consumerDone;
  }

  async close(): Promise<void> {
    if (this.#closed) {
      await this.#consumerDone;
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
    await this.#consumerDone;
  }

  async #run(handler: QueueHandler, options: QueueConsumeOptions): Promise<void> {
    for (;;) {
      const task = await this.#next();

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

  async #next(): Promise<InternalTask | undefined> {
    for (;;) {
      const task = this.#tasks[0];

      if (task === undefined) {
        if (this.#closed) return undefined;

        // Ждём enqueue или close; иначе потребитель завершился бы на пустой
        // очереди до первой задачи.
        await this.#wait();
        continue;
      }

      if (task.dueAt <= Date.now()) {
        this.#tasks.shift();
        return task;
      }

      // close уже выбросил будущие задачи, но проверка защищает от гонки.
      if (this.#closed) return undefined;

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
