import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { serve, type ListenHandle } from './index.js';
import { RawClient } from './test/raw-client.js';

const encoder = new TextEncoder();

describe('shutdown()', () => {
  const handles: ListenHandle[] = [];

  afterEach(async () => {
    await Promise.all(
      handles.map((handle) => handle.shutdown({ signal: AbortSignal.timeout(1000) })),
    );
    handles.length = 0;
  });

  it('дожидается активного запроса и закрывает соединение', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const app = createApp().get('/slow', async () => {
      await gate;
      return { ok: true };
    });

    const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 5000 });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/slow');

    // Даём запросу дойти до хендлера, затем начинаем остановку.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(handle.stats().inFlight).toBe(1);

    const stopping = handle.shutdown();
    release();

    await expect(stopping).resolves.toBe('drained');

    const response = await client.readResponse();
    expect(response.status).toBe(200);
    expect(response.headers.connection).toBe('close');
    await client.waitClosed();
  });

  it('закрывает idle keep-alive соединение сразу', async () => {
    const app = createApp().get('/', () => ({ ok: true }));
    const handle = serve(app, { port: 0, host: '127.0.0.1' });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/');
    await client.readResponse();
    expect(handle.stats().connections).toBe(1);

    const started = Date.now();
    await expect(handle.shutdown()).resolves.toBe('drained');
    expect(Date.now() - started).toBeLessThan(1000);

    await client.waitClosed();
    expect(handle.stats().connections).toBe(0);
  });

  it('после shutdown новые соединения не принимаются', async () => {
    const handle = serve(createApp(), { port: 0, host: '127.0.0.1' });
    handles.push(handle);
    await handle.ready();
    const { port } = handle;

    await handle.shutdown();

    await expect(RawClient.connect(port)).rejects.toThrow();
  });

  it('стрим без конца прибивается по таймауту', async () => {
    const app = createApp().get('/sse', () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: tick\n\n'));
          // Никогда не закрываем — как настоящий SSE.
        },
      });

      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });

    const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 100 });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/sse');
    await new Promise((resolve) => setTimeout(resolve, 50));

    await expect(handle.shutdown()).resolves.toBe('timeout');
    client.destroy();
  });

  it('in-flight дольше таймаута — timeout, а не вечное ожидание', async () => {
    let requestStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    const app = createApp().get('/slow', async () => {
      requestStarted?.();
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return { ok: true };
    });

    const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 100 });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/slow');
    await started;

    const began = Date.now();
    await expect(handle.shutdown()).resolves.toBe('timeout');
    expect(Date.now() - began).toBeLessThan(1000);

    client.destroy();
  });

  it('ctx.signal закрывает SSE до таймаута', async () => {
    let aborted = false;
    const app = createApp().get('/sse', (ctx) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: tick\n\n'));
          ctx.signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              controller.close();
            },
            { once: true },
          );
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    });

    const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 5_000 });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/sse');
    await new Promise((resolve) => setTimeout(resolve, 50));

    const started = Date.now();
    await expect(handle.shutdown()).resolves.toBe('drained');
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(aborted).toBe(true);
    client.destroy();
  });

  it('повторный shutdown идемпотентен', async () => {
    const handle = serve(createApp(), { port: 0, host: '127.0.0.1' });
    handles.push(handle);
    await handle.ready();

    const first = handle.shutdown();
    const second = handle.shutdown();

    expect(second).toBe(first);
    await expect(first).resolves.toBe('drained');
  });

  it('отменённый signal закрывает всё сразу', async () => {
    const app = createApp().get('/slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return { ok: true };
    });

    const handle = serve(app, { port: 0, host: '127.0.0.1', shutdownTimeout: 10_000 });
    handles.push(handle);
    await handle.ready();

    const client = await RawClient.connect(handle.port);
    client.request('GET', '/slow');
    await new Promise((resolve) => setTimeout(resolve, 50));

    const controller = new AbortController();
    const stopping = handle.shutdown({ signal: controller.signal });
    controller.abort();

    await expect(stopping).resolves.toBe('timeout');
    client.destroy();
  });
});
