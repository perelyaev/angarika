import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createMemoryQueue } from './memory.js';
import { createQueueWorkerFeature } from './feature.js';

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timeout: ${label}`);
}

describe('createQueueWorkerFeature', () => {
  it('openConsumer в start, stop ждёт in-flight handler и не закрывает очередь', async () => {
    const queue = createMemoryQueue();
    const seen: string[] = [];
    let handlerStarted = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = createApp().mount(createQueueWorkerFeature(), {
      queue,
      handler: async (task) => {
        seen.push(task.name);
        if (task.name === 'slow') {
          handlerStarted = true;
          await gate;
        }
      },
    });
    expect(app.routes()).toEqual([]);
    expect(app.featureMigrations()).toEqual([]);

    await app.start();
    await queue.enqueue('fast', { ok: true });
    await waitFor(() => seen.includes('fast'), 'fast handler');
    await queue.enqueue('slow', { ok: true });
    await waitFor(() => handlerStarted, 'slow handler');

    let stopped = false;
    const stopping = app.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    expect(seen).toEqual(['fast', 'slow']);
    release();
    await stopping;
    expect(stopped).toBe(true);
    await expect(app.health()).resolves.toMatchObject({ status: 'unavailable' });
    // очередь не закрыта фичей: handle снимает только свой consumer
    await expect(queue.enqueue('after-stop', { ok: true })).resolves.toEqual(expect.any(String));
    const next = await queue.openConsumer(() => undefined);
    await next.stop();
    await queue.close();
  });

  it('health отражает запущенный consumer', async () => {
    const queue = createMemoryQueue();
    const app = createApp().mount(createQueueWorkerFeature(), {
      queue,
      handler: () => undefined,
    });
    await expect(app.health()).resolves.toMatchObject({ status: 'unavailable' });
    await app.start();
    await expect(app.health()).resolves.toMatchObject({
      status: 'ok',
      checks: { 'queue-worker': 'ok' },
    });
    await app.stop();
    await queue.close();
  });

  it('health DLQ-очереди отдаёт stats и degraded при dead>0', async () => {
    const stats = { queued: 2, reserved: 1, dead: 1 };
    const base = createMemoryQueue();
    const queue = Object.assign(base, {
      deliveryGuarantee: 'at-least-once' as const,
      deadLetterSupport: 'inspectable' as const,
      stats: () => Promise.resolve(stats),
      dlqList: () => Promise.resolve({ entries: [] }),
      dlqRequeue: () => Promise.resolve({ taskId: 'task-1' }),
    });
    const app = createApp().mount(createQueueWorkerFeature(), {
      queue,
      handler: () => undefined,
    });
    await app.start();
    await expect(app.health()).resolves.toMatchObject({
      status: 'degraded',
      checks: { 'queue-worker': 'degraded' },
      details: {
        features: {
          'queue-worker': {
            status: 'degraded',
            checks: { lifecycle: 'ok', consumer: 'ok', deadLetters: 'degraded' },
            details: { queue: stats },
          },
        },
      },
    });
    await app.stop();
    await queue.close();
  });

  it('сбой stats() не даёт ok: degraded и queueError в details', async () => {
    const base = createMemoryQueue();
    const queue = Object.assign(base, {
      deliveryGuarantee: 'at-least-once' as const,
      deadLetterSupport: 'inspectable' as const,
      stats: () => Promise.reject(new Error('sqlite busy')),
      dlqList: () => Promise.resolve({ entries: [] }),
      dlqRequeue: () => Promise.resolve({ taskId: 'task-1' }),
    });
    const app = createApp().mount(createQueueWorkerFeature(), {
      queue,
      handler: () => undefined,
    });
    await app.start();
    await expect(app.health()).resolves.toMatchObject({
      status: 'degraded',
      checks: { 'queue-worker': 'degraded' },
      details: {
        features: {
          'queue-worker': {
            status: 'degraded',
            checks: { lifecycle: 'ok', consumer: 'ok', deadLetters: 'degraded' },
            details: { queueError: 'sqlite busy' },
          },
        },
      },
    });
    await app.stop();
    await queue.close();
  });
});
