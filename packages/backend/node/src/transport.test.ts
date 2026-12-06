import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '@angarika/backend-core';
import { listen, type ListenHandle } from './index.js';
import { RawClient } from './test/raw-client.js';

describe('транспорт: крайние случаи HTTP', () => {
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

  it('обрыв клиента прекращает чтение потока ответа', async () => {
    let pulled = 0;
    let handlerCalled = false;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024));
        // Даём event loop обработать close: реальный файл тоже уступает I/O.
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
    });
    const handle = await start(
      createApp().get('/stream', () => {
        handlerCalled = true;
        return new Response(stream);
      }),
    );
    const client = await RawClient.connect(handle.port);

    client.request('GET', '/stream');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(handlerCalled).toBe(true);
    expect(pulled).toBeGreaterThan(0);
    client.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterClose = pulled;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(pulled).toBe(afterClose);
  });

  it('переиспользует keep-alive соединение для двух запросов', async () => {
    const handle = await start(createApp().get('/json', () => ({ ok: true })));
    const client = await RawClient.connect(handle.port);

    client.request('GET', '/json');
    const first = await client.readResponse();
    client.request('GET', '/json');
    const second = await client.readResponse();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(client.closed).toBe(false);
    client.destroy();
  });

  it('обрабатывает два запроса, отправленных подряд (pipelining)', async () => {
    let counter = 0;
    const handle = await start(
      createApp().get('/count', () => {
        counter += 1;
        return { counter };
      }),
    );
    const client = await RawClient.connect(handle.port);

    client.request('GET', '/count');
    client.request('GET', '/count');

    const first = await client.readResponse();
    const second = await client.readResponse();

    expect(JSON.parse(first.body)).toEqual({ counter: 1 });
    expect(JSON.parse(second.body)).toEqual({ counter: 2 });
    client.destroy();
  });

  it('отвечает на запрос после полузакрытия со стороны клиента', async () => {
    const handle = await start(createApp().get('/json', () => ({ ok: true })));
    const client = await RawClient.connect(handle.port);

    client.request('GET', '/json');
    // FIN от клиента, но сокет ещё читаем — сервер должен успеть ответить.
    client.halfClose();

    const response = await client.readResponse();
    expect(response.status).toBe(200);
    client.destroy();
  });

  it('Content-Length больше реального тела: запрос не считается завершённым', async () => {
    const handle = await start(createApp().post('/echo', (ctx) => ctx.body));
    const client = await RawClient.connect(handle.port);

    client.write('POST /echo HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\nshort');
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Запрос висит на чтении тела — соединение активно, и shutdown упирается в таймаут.
    await expect(handle.shutdown()).resolves.toBe('timeout');
    client.destroy();
  });

  it('отвечает 400 на битый запрос', async () => {
    const handle = await start(createApp().get('/', () => 'ok'));
    const client = await RawClient.connect(handle.port);

    // Строка без двоеточия — невалидный заголовок.
    client.write('GET / HTTP/1.1\r\nHost 127.0.0.1\r\n\r\n');

    const response = await client.readResponse();
    expect(response.status).toBe(400);
    client.destroy();
  });
});
