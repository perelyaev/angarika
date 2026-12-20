import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import type { StoragePort } from '@angarika/db';
import { createHub } from './hub.js';
import { createHubFeature } from './feature.js';

describe('createHubFeature', () => {
  it('монтирует WS-маршрут и stop ждёт drainHistory (in-flight history writes)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let writes = 0;
    const storage: StoragePort = {
      get: () => Promise.resolve(undefined),
      set: () => {
        writes += 1;
        return writes === 1 ? gate : Promise.resolve();
      },
      delete: () => Promise.resolve(false),
      has: () => Promise.resolve(false),
      keys: () => Promise.resolve([]),
      clear: () => Promise.resolve(),
    };
    const hub = createHub({ storage });
    const app = createApp().mount(createHubFeature(), {
      hub,
      webSocket: { path: '/hub/ws', handler: () => undefined },
    });
    expect(app.routes().some((route) => route.method === 'WS' && route.path === '/hub/ws')).toBe(
      true,
    );

    await app.start();
    hub.join('room', {
      id: 'socket-1',
      data: new Map<string, unknown>(),
      send: () => 0,
      close: () => undefined,
      bufferedAmount: 0,
      onDrain: () => undefined,
      onMessage: () => undefined,
      onError: () => undefined,
      onClose: () => undefined,
      onDispose: () => undefined,
    });
    hub.broadcast('room', 'hello');
    let stopped = false;
    const stopping = app.stop().then(() => {
      stopped = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    expect(writes).toBe(1);
    await expect(app.health()).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('без webSocket монтирует только lifecycle и health', async () => {
    const hub = createHub();
    const app = createApp().mount(createHubFeature(), { hub });
    expect(app.routes()).toEqual([]);
    await app.start();
    await expect(app.health()).resolves.toMatchObject({
      status: 'ok',
      checks: { hub: 'ok' },
    });
    await app.stop();
  });
});
