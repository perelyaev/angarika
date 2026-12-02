import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '@angarika/backend-core';
import { listen, type ListenHandle } from '@angarika/backend-node';
import { upgradeWebSockets } from './index.js';

describe('upgradeWebSockets', () => {
  const handles: ListenHandle[] = [];
  const clients: WebSocket[] = [];

  afterEach(async () => {
    for (const client of clients) client.terminate();
    clients.length = 0;

    await Promise.all(
      handles.map((handle) => handle.shutdown({ signal: AbortSignal.timeout(1000) })),
    );
    handles.length = 0;
  });

  async function start(app: App): Promise<ListenHandle> {
    const handle = listen(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      upgrade: upgradeWebSockets(app),
    });
    await handle.ready();
    handles.push(handle);
    return handle;
  }

  async function connect(handle: ListenHandle, path: string): Promise<WebSocket> {
    const client = new WebSocket(`ws://127.0.0.1:${String(handle.port)}${path}`);
    clients.push(client);

    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', reject);
    });

    return client;
  }

  function nextMessage(client: WebSocket): Promise<string> {
    return new Promise((resolve) => {
      client.once('message', (data: WebSocket.RawData) => {
        resolve(Buffer.from(data as ArrayBuffer).toString('utf8'));
      });
    });
  }

  it('отвечает эхом на текстовые сообщения', async () => {
    const app = createApp().ws('/echo', (socket) => {
      socket.onMessage((data) => {
        socket.send(data);
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/echo');

    const reply = nextMessage(client);
    client.send('привет');

    await expect(reply).resolves.toBe('привет');
  });

  it('WS на том же TCP не выглядит вторым in-flight', async () => {
    const app = createApp().ws('/echo', () => undefined);
    const handle = await start(app);

    expect(handle.stats().connections).toBe(0);

    const client = await connect(handle, '/echo');
    await new Promise((resolve) => setTimeout(resolve, 20));

    const stats = handle.stats();
    expect(stats.connections).toBe(1);
    expect(stats.states.ws).toBe(1);
    expect(stats.inFlight).toBe(0);

    client.close();
  });

  it('отклонённый апгрейд — HTTP-ответ, сокет не создан', async () => {
    const app = createApp();
    app.use(() => {
      throw new Error('no auth');
    });
    app.ws('/chat', () => undefined);

    const handle = await start(app);
    const client = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/chat`);
    clients.push(client);

    const error = await new Promise<Error>((resolve) => {
      client.once('error', resolve);
    });

    expect(error).toBeInstanceOf(Error);
    expect(handle.stats().states.ws).toBe(0);
  });

  it('доставляет бинарные сообщения', async () => {
    const app = createApp().ws('/bin', (socket) => {
      socket.onMessage((data) => {
        socket.send(data);
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/bin');

    const reply = new Promise<Buffer>((resolve) => {
      client.once('message', (data: WebSocket.RawData) => {
        resolve(Buffer.from(data as ArrayBuffer));
      });
    });

    client.send(new Uint8Array([1, 2, 3]));

    await expect(reply).resolves.toEqual(Buffer.from([1, 2, 3]));
  });

  it('close() с сервера закрывает соединение с кодом', async () => {
    const app = createApp().ws('/close', (socket) => {
      socket.close(1000, 'bye');
    });

    const handle = await start(app);
    const client = await connect(handle, '/close');

    const code = await new Promise<number>((resolve) => {
      client.once('close', resolve);
    });

    expect(code).toBe(1000);
  });

  it('shutdown закрывает открытые WS и завершается', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const handle = await start(app);
    const client = await connect(handle, '/chat');

    const closed = new Promise<void>((resolve) => {
      client.once('close', () => {
        resolve();
      });
    });

    const result = await handle.shutdown();
    expect(['drained', 'timeout']).toContain(result);

    await closed;
  });

  it('без upgrade в listen — ошибка старта с подсказкой', () => {
    const app = createApp().ws('/chat', () => undefined);

    expect(() => listen(app, { port: 0 })).toThrow(/backend-node-ws/);
  });
});
