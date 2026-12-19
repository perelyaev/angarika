/**
 * Контракт-сьют очереди Angarika (1.10). v3 + сверка с адаптерами.
 *
 * Уровни:
 *  - describeQueuePortContract — поверхность QueuePort и consumer handle
 *    для любого адаптера;
 *  - describeAtLeastOnceQueueContract — только повторная доставка,
 *    visibility и рост attempts;
 *  - describeDeadLetterQueueContract — отдельный профиль DLQ: исчерпание
 *    попыток, наблюдаемость и остановка доставки.
 *
 * API handler-based: успешный handler — неявный ack, исключение — неявный nack.
 * Явных take/ack/nack нет. openConsumer() возвращает handle с собственным
 * stop(); legacy consume() остаётся обёрткой до мажора.
 * close() без опций; drainTimeoutMs задаётся при создании.
 */
import { describe, expect, it } from 'vitest';

/**
 * Структурные копии QueuePort/QueueTask, а не импорт из @angarika/queue:
 * сьют должен компилироваться против произвольного адаптера и не тянуть
 * ядро или пакет очереди в runtime. Расхождение с портом ловит typecheck
 * самих адаптеров.
 */
export interface QueueTaskLike {
  id: string;
  name: string;
  payload: unknown;
  /** Номер доставки, 1-based. */
  attempts?: number;
}

export interface QueuePortLike {
  enqueue(name: string, payload: unknown, options?: { delayMs?: number }): Promise<string>;
  openConsumer(
    handler: (task: QueueTaskLike) => void | Promise<void>,
    options?: { onError?: (error: unknown, task: QueueTaskLike) => void },
  ): Promise<QueueConsumerLike>;
  consume(
    handler: (task: QueueTaskLike) => void | Promise<void>,
    options?: { onError?: (error: unknown, task: QueueTaskLike) => void },
  ): Promise<void>;
  close(): Promise<void>;
}

export interface QueueConsumerLike {
  readonly done: Promise<void>;
  stop(): Promise<void>;
}

export interface QueueStatsLike {
  queued: number;
  reserved: number;
  dead: number;
}

export type QueueInstance = QueuePortLike & {
  stats: () => Promise<QueueStatsLike>;
};

export interface AtLeastOnceQueueInstance extends QueueInstance {
  readonly deliveryGuarantee: 'at-least-once';
}

export interface DeadLetterEntryLike {
  readonly id: string;
  readonly name: string;
  readonly attempts: number;
  readonly reason: string;
}

export interface DeadLetterPageLike {
  readonly entries: readonly DeadLetterEntryLike[];
  readonly nextCursor?: string;
}

export interface DeadLetterQueueInstance extends AtLeastOnceQueueInstance {
  readonly deadLetterSupport: 'inspectable';
  dlqList(options?: {
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<DeadLetterPageLike>;
}

export interface ClockLike {
  now(): number;
  advance(ms: number): void;
}

export type QueuePortFactory = () => QueuePortLike;

export interface CreateOptions {
  now?: () => number;
  maxAttempts?: number;
  drainTimeoutMs?: number;
  visibilityTimeoutMs?: number;
}

export interface QueueHarness {
  /** Один инстанс на свежем файле БД. */
  single(options?: CreateOptions): Promise<QueueInstance>;
  /** Инстансы на ОДНОМ свежем файле БД — для конкурирующих потребителей. */
  shared(count: number, options?: CreateOptions): Promise<QueueInstance[]>;
  clock: ClockLike;
  visibilityMs: number;
  maxAttempts: number;
  pollIntervalMs: number;
}

export interface AtLeastOnceQueueHarness extends QueueHarness {
  single(options?: CreateOptions): Promise<AtLeastOnceQueueInstance>;
  shared(count: number, options?: CreateOptions): Promise<AtLeastOnceQueueInstance[]>;
}

export interface DeadLetterQueueHarness extends AtLeastOnceQueueHarness {
  single(options?: CreateOptions): Promise<DeadLetterQueueInstance>;
  shared(count: number, options?: CreateOptions): Promise<DeadLetterQueueInstance[]>;
}

async function flush(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`условие не выполнилось за ${String(timeoutMs)}мс`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

async function untilClock(
  cond: () => boolean | Promise<boolean>,
  clock: ClockLike,
  opts: { stepMs: number; maxSteps?: number; pollIntervalMs?: number },
): Promise<void> {
  const max = opts.maxSteps ?? 200;
  const poll = opts.pollIntervalMs;
  for (let i = 0; i < max; i += 1) {
    if (await cond()) return;
    clock.advance(opts.stepMs);
    if (poll === undefined) {
      await flush();
    } else {
      await new Promise<void>((resolve) => setTimeout(resolve, poll + 20));
    }
  }
  throw new Error(`условие не выполнилось за ${String(max * opts.stepMs)}мс фейкового времени`);
}

export function describeQueuePortContract(factory: QueuePortFactory): void {
  describe('QueuePort: базовый контракт', () => {
    it('доставляет задачу без ретраев в успешном сценарии', async () => {
      const q = factory();
      const seen: { name: string; payload: unknown; attempts: number | undefined }[] = [];
      await q.enqueue('mail.send', { to: 'user@example.com' });

      const consuming = q.consume((task) => {
        seen.push({ name: task.name, payload: task.payload, attempts: task.attempts });
      });
      await waitFor(() => seen.length >= 1);
      await q.close();
      await consuming;

      expect(seen).toEqual([
        { name: 'mail.send', payload: { to: 'user@example.com' }, attempts: 1 },
      ]);
    });

    it('доставляет несколько задач без дубликатов у одного потребителя', async () => {
      const q = factory();
      const names: string[] = [];
      for (const n of ['a', 'b', 'c']) {
        await q.enqueue(`job.${n}`, { n });
      }
      const consuming = q.consume((task) => {
        names.push(task.name);
      });
      await waitFor(() => names.length >= 3);
      await q.close();
      await consuming;

      expect(names).toHaveLength(3);
      expect([...names].sort()).toEqual(['job.a', 'job.b', 'job.c']);
    });

    it('переживает unicode и спецсимволы в payload', async () => {
      const q = factory();
      const payload = { text: 'привет мир 🌍', html: '<script>alert("&")</script>' };
      let delivered: unknown;
      await q.enqueue('raw.payload', payload);
      const consuming = q.consume((task) => {
        delivered = task.payload;
      });
      await waitFor(() => delivered !== undefined);
      await q.close();
      await consuming;

      expect(delivered).toEqual(payload);
    });

    it('enqueue возвращает строковый id', async () => {
      const q = factory();
      const id = await q.enqueue('any.task', { x: 1 });
      expect(typeof id).toBe('string');
      await q.close();
    });

    it('enqueue после close отклоняется', async () => {
      const q = factory();
      await q.close();

      await expect(q.enqueue('late.task', { x: 1 })).rejects.toBeInstanceOf(Error);
    });

    it('второй consume на том же инстансе отклоняется', async () => {
      const q = factory();
      const consuming = q.consume(() => undefined);

      await expect(q.consume(() => undefined)).rejects.toBeInstanceOf(Error);
      await q.close();
      await consuming;
    });

    it('исключение handler — неявный nack: onError получает ошибку и задачу', async () => {
      const q = factory();
      const boom = new Error('handler failed');
      let caught: { error: unknown; task: QueueTaskLike } | undefined;
      await q.enqueue('failing.task', { x: 1 });

      const consuming = q.consume(
        () => {
          throw boom;
        },
        {
          onError(error, task) {
            caught ??= { error, task };
          },
        },
      );
      await waitFor(() => caught !== undefined);
      await q.close();
      await consuming;

      expect(caught?.error).toBe(boom);
      expect(caught?.task.name).toBe('failing.task');
    });

    it('close() дожидается in-flight handler', async () => {
      const q = factory();
      let started = false;
      let finished = false;
      await q.enqueue('slow.task', { ms: 50 });

      const consuming = q.consume(async () => {
        started = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        finished = true;
      });
      await waitFor(() => started);
      await q.close();
      await consuming;

      expect(finished).toBe(true);
    });

    it('handle: stop() ждёт in-flight, не закрывает очередь и не берёт новые задачи', async () => {
      const q = factory();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started = false;
      let finished = false;
      const seen: string[] = [];

      const consumer = await q.openConsumer(async (task) => {
        seen.push(task.name);
        if (task.name === 'first') {
          started = true;
          await gate;
          finished = true;
        }
      });

      await q.enqueue('first', { n: 1 });
      await waitFor(() => started);

      let stopped = false;
      const stopping = consumer.stop().then(() => {
        stopped = true;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(stopped).toBe(false);

      // Задача, появившаяся после stop(), остаётся очереди и не должна
      // достаться останавливаемому потребителю.
      await q.enqueue('second', { n: 2 });
      release();
      await stopping;
      await consumer.done;

      expect(finished).toBe(true);
      expect(stopped).toBe(true);
      expect(seen).toEqual(['first']);

      const nextSeen: string[] = [];
      const next = await q.openConsumer((task) => {
        nextSeen.push(task.name);
      });
      await waitFor(() => nextSeen.length >= 1);
      expect(nextSeen).toEqual(['second']);

      await next.stop();
      // Повторный stop идемпотентен.
      await next.stop();
      await q.close();
    });

    it('handle: второй активный openConsumer отклоняется', async () => {
      const q = factory();
      const consumer = await q.openConsumer(() => undefined);

      await expect(q.openConsumer(() => undefined)).rejects.toBeInstanceOf(Error);

      await consumer.stop();
      await q.close();
    });
  });
}

export function describeAtLeastOnceQueueContract(harness: AtLeastOnceQueueHarness): void {
  const { clock, visibilityMs, pollIntervalMs } = harness;
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs + 20));

  describe('QueuePort: at-least-once', () => {
    it('KILL: незавершённый handler возвращает задачу второму потребителю', async () => {
      const pair = await harness.shared(2, { now: () => clock.now() });
      const q1 = pair[0];
      const q2 = pair[1];
      if (q1 === undefined || q2 === undefined)
        throw new Error('shared(2) вернул меньше инстансов');

      let resolveFirst!: () => void;
      const firstDone = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });

      await q1.enqueue('mail.send', { to: 'a@b' });

      const delivered: { who: string; payload: unknown; attempts: number | undefined }[] = [];
      const consuming1 = q1.consume(async (task) => {
        delivered.push({ who: 'q1', payload: task.payload, attempts: task.attempts });
        await firstDone;
      });
      await untilClock(() => delivered.some((entry) => entry.who === 'q1'), clock, {
        stepMs: 50,
        pollIntervalMs,
      });

      let secondDone = false;
      const consuming2 = q2.consume((task) => {
        delivered.push({ who: 'q2', payload: task.payload, attempts: task.attempts });
        secondDone = true;
      });

      clock.advance(Math.floor(visibilityMs / 2));
      await tick();
      expect(delivered.filter((entry) => entry.who === 'q2')).toHaveLength(0);

      await untilClock(() => delivered.filter((entry) => entry.who === 'q2').length >= 1, clock, {
        stepMs: Math.max(50, Math.floor(visibilityMs / 20)),
        pollIntervalMs,
      });
      expect(delivered.find((entry) => entry.who === 'q1')?.attempts).toBe(1);
      expect(delivered.find((entry) => entry.who === 'q2')?.attempts).toBe(2);

      resolveFirst();
      await flush();
      await untilClock(() => secondDone, clock, { stepMs: 50, pollIntervalMs });

      const before = delivered.length;
      clock.advance(visibilityMs * 2);
      await tick();
      clock.advance(visibilityMs * 2);
      await tick();
      expect(delivered.length).toBe(before);

      await q1.close();
      await q2.close();
      await consuming1;
      await consuming2;
    });

    it('visibilityTimeoutMs не отдаёт задачу до истечения окна', async () => {
      const pair = await harness.shared(2, { now: () => clock.now() });
      const q1 = pair[0];
      const q2 = pair[1];
      if (q1 === undefined || q2 === undefined)
        throw new Error('shared(2) вернул меньше инстансов');

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started = false;

      await q1.enqueue('held.task', { v: 1 });
      const q2Deliveries: unknown[] = [];
      const consuming1 = q1.consume(async () => {
        started = true;
        await gate;
      });
      await untilClock(() => started, clock, {
        stepMs: 50,
        pollIntervalMs,
      });

      const consuming2 = q2.consume((task) => {
        q2Deliveries.push(task.payload);
      });
      clock.advance(Math.floor(visibilityMs / 2));
      await tick();
      expect(q2Deliveries).toHaveLength(0);

      release();
      await flush();
      await q1.close();
      await q2.close();
      await consuming1;
      await consuming2;
    });

    it('nack → повторная доставка (без тайминга backoff)', async () => {
      const q = await harness.single({ now: () => clock.now() });
      let calls = 0;
      await q.enqueue('flaky.task', { n: 1 });

      const consuming = q.consume(() => {
        calls += 1;
        if (calls === 1) throw new Error('transient');
      });
      await untilClock(() => calls >= 2, clock, {
        stepMs: 500,
        maxSteps: 100,
        pollIntervalMs,
      });
      await tick();
      expect(calls).toBe(2);

      await q.close();
      await consuming;
    });

    it('attempts растёт по claim: 1, 2, …', async () => {
      const q = await harness.single({ now: () => clock.now() });
      const seen: number[] = [];
      await q.enqueue('attempts.task', { n: 1 });

      const consuming = q.consume((task) => {
        seen.push(task.attempts ?? 0);
        if (seen.length === 1) throw new Error('retry');
      });
      await untilClock(() => seen.length >= 2, clock, {
        stepMs: 500,
        maxSteps: 100,
        pollIntervalMs,
      });
      expect(seen.slice(0, 2)).toEqual([1, 2]);

      await q.close();
      await consuming;
    });

    it('delayMs: до срока не выдаётся, после — выдаётся', async () => {
      const q = await harness.single({ now: () => clock.now() });
      const delivered: unknown[] = [];
      const delayMs = 5_000;
      await q.enqueue('delayed.task', { n: 1 }, { delayMs });

      const consuming = q.consume((task) => {
        delivered.push(task.payload);
      });
      clock.advance(Math.floor(delayMs / 2));
      await tick();
      expect(delivered).toHaveLength(0);

      await untilClock(() => delivered.length >= 1, clock, {
        stepMs: 500,
        maxSteps: 50,
        pollIntervalMs,
      });

      await q.close();
      await consuming;
    });
  });
}

export function describeDeadLetterQueueContract(harness: DeadLetterQueueHarness): void {
  const { clock, visibilityMs, maxAttempts, pollIntervalMs } = harness;
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs + 20));

  describe('QueuePort: DLQ', () => {
    it('исчерпание попыток → DLQ, доставка останавливается и запись наблюдаема', async () => {
      const q = await harness.single({ now: () => clock.now(), maxAttempts });
      let deliveries = 0;
      await q.enqueue('poison.task', { n: 1 });

      const consuming = q.consume(() => {
        deliveries += 1;
        throw new Error('always fails');
      });
      await untilClock(() => deliveries >= maxAttempts, clock, {
        stepMs: 5_000,
        maxSteps: 50,
        pollIntervalMs,
      });

      const afterDlq = deliveries;
      clock.advance(visibilityMs * 3);
      await tick();
      clock.advance(visibilityMs * 3);
      await tick();
      expect(deliveries).toBe(afterDlq);

      const stats = await q.stats();
      expect(stats.dead).toBe(1);

      const page = await q.dlqList();
      const entry = page.entries.find((candidate) => candidate.name === 'poison.task');
      expect(entry).toMatchObject({ attempts: maxAttempts });
      expect(entry?.reason).not.toBe('');

      await q.close();
      await consuming;
    }, 10_000);
  });
}
