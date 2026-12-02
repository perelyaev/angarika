import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/backend-core';
import { listen, type ListenHandle } from './index.js';
import { RawClient } from './test/raw-client.js';

const encoder = new TextEncoder();

describe('состояния сокета в реестре', () => {
  const handles: ListenHandle[] = [];

  afterEach(async () => {
    await Promise.all(
      handles.map((handle) => handle.shutdown({ signal: AbortSignal.timeout(1000) })),
    );
    handles.length = 0;
  });

  async function start(app: ReturnType<typeof createApp>): Promise<ListenHandle> {
    const handle = listen(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 500 });
    handles.push(handle);
    await handle.ready();
    return handle;
  }

  it('новое соединение — idle', async () => {
    const handle = await start(createApp());
    const client = await RawClient.connect(handle.port);

    expect(handle.stats().states.idle).toBe(1);

    client.destroy();
  });

  it('во время запроса — reading', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handle = await start(
      createApp().get('/slow', async () => {
        await gate;
        return { ok: true };
      }),
    );

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));

    const stats = handle.stats();
    expect(stats.states.reading).toBe(1);
    expect(stats.inFlight).toBe(1);

    release();
    await client.readResponse();
    client.destroy();
  });

  it('во время стрима — streaming', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handle = await start(
      createApp().get('/sse', () => {
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('data: tick\n\n'));
            // Висит, пока тест не отпустит.
            await gate;
            controller.close();
          },
        });

        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }),
    );

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/sse');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(handle.stats().states.streaming).toBe(1);

    release();
    client.destroy();
  });

  it('после ответа — снова idle', async () => {
    const handle = await start(createApp().get('/json', () => ({ ok: true })));
    const client = await RawClient.connect(handle.port);

    client.request('GET', '/json');
    await client.readResponse();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const stats = handle.stats();
    expect(stats.states.idle).toBe(1);
    expect(stats.inFlight).toBe(0);

    client.destroy();
  });
});
