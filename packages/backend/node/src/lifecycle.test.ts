import { describe, expect, it } from 'vitest';
import { createApp, defineFeature } from '@angarika/core';
import { serve } from './index.js';

describe('serve() + feature lifecycle', () => {
  it('ready ждёт start, shutdown ждёт stop в обратном порядке', async () => {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = defineFeature({
      name: 'first',
      create: () => ({
        async start() {
          await Promise.resolve();
          log.push('start:first');
        },
        async stop() {
          await Promise.resolve();
          log.push('stop:first');
        },
      }),
    });
    const second = defineFeature({
      name: 'second',
      create: () => ({
        async start() {
          await Promise.resolve();
          log.push('start:second');
        },
        async stop() {
          await Promise.resolve();
          log.push('stop:second');
          await gate;
        },
      }),
    });
    const app = createApp().mount(first, {}).mount(second, {});
    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 1000,
    });
    await handle.ready();
    expect(log).toEqual(['start:first', 'start:second']);

    let stopped = false;
    const stopping = handle.shutdown().then((result) => {
      stopped = true;
      return result;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    expect(log).toEqual(['start:first', 'start:second', 'stop:second']);

    release();
    await expect(stopping).resolves.toBe('drained');
    expect(log).toEqual(['start:first', 'start:second', 'stop:second', 'stop:first']);
  });
});
