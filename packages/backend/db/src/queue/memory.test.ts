/* eslint-disable @typescript-eslint/no-deprecated -- тесты намеренно проверяют legacy consume() 1.x */
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { AtLeastOnceQueuePort, DeadLetterQueuePort } from './contract.js';
import { createMemoryQueue, MemoryQueue } from './memory.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('MemoryQueue', () => {
  it('не выдаёт себя за durable-профиль: at-least-once и DLQ не заявлены', () => {
    const queue = createMemoryQueue();

    expectTypeOf(queue).not.toExtend<AtLeastOnceQueuePort>();
    expectTypeOf(queue).not.toExtend<DeadLetterQueuePort>();
    expect(queue).not.toHaveProperty('deliveryGuarantee');
    expect(queue).not.toHaveProperty('deadLetterSupport');
  });

  it('FIFO и graceful close: задачи до close дорабатывают', async () => {
    const queue = createMemoryQueue();
    const seen: string[] = [];
    const done = queue.consume((task) => {
      seen.push(task.name);
    });

    await queue.enqueue('first', 1);
    await queue.enqueue('second', 2);
    await queue.enqueue('third', 3);

    await queue.close();
    await done;

    expect(seen).toEqual(['first', 'second', 'third']);
  });

  it('delay — одноразовый сдвиг, не расписание', async () => {
    vi.useFakeTimers();
    const queue = new MemoryQueue();
    const seen: string[] = [];
    const done = queue.consume((task) => {
      seen.push(task.name);
    });

    await queue.enqueue('now', null);
    await queue.enqueue('later', null, { delayMs: 1000 });

    await vi.advanceTimersByTimeAsync(999);
    expect(seen).toEqual(['now']);

    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(['now', 'later']);

    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual(['now', 'later']);

    await queue.close();
    await done;
  });

  it('ошибка хендлера не ретраится и уходит в onError', async () => {
    const queue = createMemoryQueue();
    const seen: string[] = [];
    const errors: string[] = [];
    const done = queue.consume(
      (task) => {
        seen.push(task.name);
        if (task.name === 'bad') throw new Error('boom');
      },
      {
        onError(error, task) {
          errors.push(`${task.name}:${String(error)}`);
        },
      },
    );

    await queue.enqueue('bad', null);
    await queue.enqueue('good', null);
    await queue.close();
    await done;

    expect(seen).toEqual(['bad', 'good']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('bad');
  });

  it('close ждёт in-flight задачу', async () => {
    const queue = createMemoryQueue();
    let finished = false;
    const done = queue.consume(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished = true;
    });

    await queue.enqueue('slow', null);
    await queue.close();

    expect(finished).toBe(true);
    await done;
  });

  it('после close enqueue и consume отклоняются', async () => {
    const queue = createMemoryQueue();
    await queue.close();

    await expect(queue.enqueue('x', null)).rejects.toThrow(/закрыта/u);
    await expect(queue.consume(() => undefined)).rejects.toThrow(/закрыта/u);
  });

  it('второй потребитель — ошибка', async () => {
    const queue = createMemoryQueue();
    const done = queue.consume(() => undefined);

    await expect(queue.consume(() => undefined)).rejects.toThrow(/потребитель/u);

    await queue.close();
    await done;
  });

  it('невалидные name/delay — RangeError', async () => {
    const queue = createMemoryQueue();

    await expect(queue.enqueue('', null)).rejects.toThrow(RangeError);
    await expect(queue.enqueue('x', null, { delayMs: -1 })).rejects.toThrow(RangeError);
    await queue.close();
  });

  it('maxPayloadBytes отклоняет большой payload', async () => {
    const queue = createMemoryQueue({ maxPayloadBytes: 8 });

    await expect(queue.enqueue('big', 'x'.repeat(20))).rejects.toThrow(/maxPayloadBytes=8/u);
    await expect(queue.enqueue('small', 'ok')).resolves.toEqual(expect.any(String));
    await queue.close();
  });

  it('без maxPayloadBytes принимает несериализуемый payload', async () => {
    const queue = createMemoryQueue();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    await expect(queue.enqueue('cyclic', cyclic)).resolves.toEqual(expect.any(String));
    await queue.close();
  });

  it('maxPayloadBytes отклоняет payload без JSON-представления', async () => {
    const queue = createMemoryQueue({ maxPayloadBytes: 1024 });

    await expect(queue.enqueue('undefined', undefined)).rejects.toThrow(/JSON/u);
    await queue.close();
  });

  it('id уникальны в пределах очереди', async () => {
    const queue = createMemoryQueue();

    const first = await queue.enqueue('a', null);
    const second = await queue.enqueue('b', null);

    expect(first).not.toBe(second);
    await queue.close();
  });

  it('maxSize: переполнение отклоняет enqueue, а не теряет задачу', async () => {
    const queue = createMemoryQueue({ maxSize: 2 });
    const seen: string[] = [];

    await queue.enqueue('a', null);
    await queue.enqueue('b', null);
    await expect(queue.enqueue('c', null)).rejects.toThrow(/переполнена \(maxSize=2\)/u);

    const done = queue.consume((task) => {
      seen.push(task.name);
    });

    await queue.close();
    await done;

    expect(seen).toEqual(['a', 'b']);
  });

  it('maxSize: невалидное значение — RangeError', () => {
    expect(() => createMemoryQueue({ maxSize: 0 })).toThrow(RangeError);
    expect(() => createMemoryQueue({ maxSize: -1 })).toThrow(RangeError);
    expect(() => createMemoryQueue({ maxSize: 1.5 })).toThrow(RangeError);
  });
});
