import { afterEach, describe, expect, it } from 'vitest';
import { connect as connectTcp } from 'node:net';
import WebSocket from 'ws';
import {
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  createApp,
  type App,
  type LoggerPort,
  type SocketLike,
} from '@angarika/core';
import { serve, type ListenHandle } from '@angarika/node';
import { websocket, upgradeWebSockets, type WebSocketOptions } from './index.js';

describe('websocket()', () => {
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

  async function start(app: App, options: WebSocketOptions = {}): Promise<ListenHandle> {
    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      ...websocket(app, options),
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

  /** Сырой handshake по HTTP: заголовки ответа видны до WS-клиента. */
  function rawHandshake(
    port: number,
    path: string,
    protocols: readonly string[],
  ): Promise<{ status: number; headers: Record<string, string> }> {
    return new Promise((resolve, reject) => {
      const socket = connectTcp(port, '127.0.0.1');
      let buffer = '';

      socket.setEncoding('utf8');
      socket.once('error', reject);

      socket.on('connect', () => {
        socket.write(
          [
            `GET ${path} HTTP/1.1`,
            `Host: 127.0.0.1:${String(port)}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            `Sec-WebSocket-Protocol: ${protocols.join(', ')}`,
            '',
            '',
          ].join('\r\n'),
        );
      });

      socket.on('data', (chunk: string) => {
        buffer += chunk;

        const end = buffer.indexOf('\r\n\r\n');
        if (end === -1) return;

        socket.destroy();

        const [statusLine, ...headerLines] = buffer.slice(0, end).split('\r\n');
        const headers: Record<string, string> = {};

        for (const line of headerLines) {
          const separator = line.indexOf(':');
          if (separator > 0) {
            headers[line.slice(0, separator).toLowerCase()] = line.slice(separator + 1).trim();
          }
        }

        resolve({ status: Number(statusLine?.split(' ')[1] ?? 0), headers });
      });

      setTimeout(() => {
        socket.destroy();
        reject(new Error('handshake timeout'));
      }, 2000).unref();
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

  it('клиент предложил subprotocol, приложение не выбрало — 101 без заголовка', async () => {
    const app = createApp().ws('/plain', () => undefined);

    const handle = await start(app);
    const handshake = await rawHandshake(handle.port, '/plain', ['chat']);

    // Сервер не подменяет выбор приложения: заголовка согласования нет.
    // Клиент (ws, браузер) такой ответ по RFC 6455 обязан отклонить.
    expect(handshake.status).toBe(101);
    expect(handshake.headers['sec-websocket-protocol']).toBeUndefined();
  });

  it('приложение выбрало subprotocol — он согласуется в handshake', async () => {
    const app = createApp()
      .use((ctx, next) => {
        ctx.webSocket({ subprotocol: 'chat' });
        return next();
      })
      .ws('/chat', () => undefined);

    const handle = await start(app);
    const client = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/chat`, ['chat']);

    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', reject);
    });

    expect(client.protocol).toBe('chat');
  });

  it('upgradeWebSockets — deprecated alias websocket()', () => {
    // Проверяем сам deprecated-алиас — здесь его использование намеренное.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(upgradeWebSockets).toBe(websocket);
  });

  it('heartbeatMs: невалидное значение — ошибка конфигурации', () => {
    const app = createApp().ws('/x', () => undefined);

    expect(() => websocket(app, { heartbeatMs: -1 })).toThrow(RangeError);
    expect(() => websocket(app, { heartbeatMs: 1.5 })).toThrow(RangeError);
  });

  it('throw в onMessage не роняет процесс, а уходит в onError', async () => {
    const errors: Error[] = [];
    const app = createApp().ws('/throwing', (socket) => {
      socket.onError((error) => errors.push(error));
      socket.onMessage(() => {
        throw new Error('boom');
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/throwing');

    client.send('first');
    client.send('second');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(errors.map((error) => error.message)).toEqual(['boom', 'boom']);
    expect(handle.stats().states.ws).toBe(1);
  });

  it('maxPayload закрывает сокет на слишком большом сообщении', async () => {
    const app = createApp().ws('/limited', (socket) => {
      socket.onMessage((data) => socket.send(data));
    });

    const handle = await start(app, { maxPayload: 32 });
    const client = await connect(handle, '/limited');
    const closed = new Promise<number>((resolve) => {
      client.once('close', (code) => {
        resolve(code);
      });
    });

    client.send('x'.repeat(1024));

    await expect(closed).resolves.toBe(1009);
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
    // Контракт: WS — «стрим без конца», поэтому shutdown уходит в таймаут,
    // а не в drained. Тест охраняет именно это поведение.
    expect(result).toBe('timeout');

    await closed;
  });

  it('логирует успешный upgrade и закрытие', async () => {
    const entries: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
    const logger: LoggerPort = {
      debug: (message, fields) => {
        entries.push({ level: 'debug', message, ...(fields === undefined ? {} : { fields }) });
      },
      info: (message, fields) => {
        entries.push({ level: 'info', message, ...(fields === undefined ? {} : { fields }) });
      },
      warn: (message, fields) => {
        entries.push({ level: 'warn', message, ...(fields === undefined ? {} : { fields }) });
      },
      error: (message, fields) => {
        entries.push({ level: 'error', message, ...(fields === undefined ? {} : { fields }) });
      },
    };

    const app = createApp({ logger }).ws('/chat', () => undefined);
    const handle = await start(app);
    const client = await connect(handle, '/chat');

    expect(entries.some((entry) => entry.message === 'ws.upgrade' && entry.level === 'info')).toBe(
      true,
    );

    client.close();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(entries.some((entry) => entry.message === 'ws.close' && entry.level === 'debug')).toBe(
      true,
    );
  });

  it('без upgrade в serve — ошибка старта с подсказкой', () => {
    const app = createApp().ws('/chat', () => undefined);

    expect(() => serve(app, { port: 0 })).toThrow(/@angarika\/websocket/u);
  });

  it('send после close возвращает SEND_CLOSED', async () => {
    // Контейнер, а не let: присваивание в колбэке, а TypeScript иначе сузит
    // переменную до null и будет ругаться на обращения.
    const holder: { socket?: SocketLike } = {};
    const app = createApp().ws('/x', (socket) => {
      holder.socket = socket;
    });

    const handle = await start(app);
    await connect(handle, '/x');
    await waitFor(() => holder.socket !== undefined);
    const socket = holder.socket;
    if (socket === undefined) throw new Error('сокет не создан');

    socket.close();
    await waitFor(() => socket.send('после') === SEND_CLOSED);

    expect(socket.send('после')).toBe(SEND_CLOSED);
  });

  it('onMessage перезаписывается, а не накапливается', async () => {
    const calls: string[] = [];
    const app = createApp().ws('/x', (socket) => {
      socket.onMessage(() => {
        calls.push('first');
      });
      socket.onMessage(() => {
        calls.push('second');
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/x');
    client.send('раз');
    await waitFor(() => calls.length > 0);

    expect(calls).toEqual(['second']);
  });

  it('невалидный код закрытия — TypeError', async () => {
    const holder: { socket?: SocketLike } = {};
    const app = createApp().ws('/x', (socket) => {
      holder.socket = socket;
    });

    const handle = await start(app);
    await connect(handle, '/x');
    await waitFor(() => holder.socket !== undefined);

    expect(() => holder.socket?.close(1234)).toThrow(TypeError);
  });

  it('закрытие клиентом доходит до onClose', async () => {
    const closes: number[] = [];
    const app = createApp().ws('/x', (socket) => {
      socket.onClose((code) => {
        closes.push(code);
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/x');
    client.close(1000, 'bye');

    await waitFor(() => closes.length > 0);
    expect(closes[0]).toBe(1000);
  });

  it('пропажа клиента без close-фрейма — 1006', async () => {
    const closes: number[] = [];
    const app = createApp().ws('/x', (socket) => {
      socket.onClose((code) => {
        closes.push(code);
      });
    });

    const handle = await start(app);
    const client = await connect(handle, '/x');
    client.terminate();

    await waitFor(() => closes.length > 0);
    expect(closes[0]).toBe(1006);
  });

  it('backpressure: SEND_BACKPRESSURED, затем onDrain → SEND_OK', async () => {
    const holder: { socket?: SocketLike } = {};
    const app = createApp().ws('/x', (socket) => {
      holder.socket = socket;
    });

    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      ...websocket(app, { backpressureLimit: 1024 }),
    });
    await handle.ready();
    handles.push(handle);

    const client = await connect(handle, '/x');
    await waitFor(() => holder.socket !== undefined);
    const socket = holder.socket;
    if (socket === undefined) throw new Error('сокет не создан');

    // Клиент перестаёт читать сокет — серверный буфер заполняется.
    const raw = (client as unknown as { _socket: { pause(): void; resume(): void } })._socket;
    raw.pause();

    const chunk = 'x'.repeat(64 * 1024);
    let status = SEND_OK;
    for (let i = 0; i < 200 && status === SEND_OK; i += 1) {
      status = socket.send(chunk);
    }

    expect(status).toBe(SEND_BACKPRESSURED);

    const drained = new Promise<void>((resolve) => {
      socket.onDrain(resolve);
    });

    raw.resume();
    await drained;

    expect(socket.send('small')).toBe(SEND_OK);
  });

  it('onDrain до первого backpressure не срабатывает', async () => {
    let drained = 0;
    const app = createApp().ws('/x', (socket) => {
      // Естественный порядок: подписка сразу после подключения.
      socket.onDrain(() => {
        drained += 1;
      });
      socket.send('small');
    });

    const handle = await start(app);
    await connect(handle, '/x');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(drained).toBe(0);
  });

  it('permessage-deflate не согласуется по умолчанию', async () => {
    const app = createApp().ws('/x', () => undefined);
    const handle = await start(app);

    const client = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/x`, {
      perMessageDeflate: true,
    });
    clients.push(client);

    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', reject);
    });

    expect(client.extensions).toBe('');
    client.close();
  });
});

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();

  while (!check()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('условие не выполнилось за отведённое время');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('async-хендлер с reject закрывает сокет 1011 и не роняет процесс', async () => {
  // Намеренно async-хендлер: проверяем именно unhandled rejection.
  // eslint-disable-next-line @typescript-eslint/no-misused-promises
  const app = createApp().ws('/async-error', async () => {
    await Promise.resolve();
    throw new Error('async boom');
  });
  const handle = serve(app, {
    port: 0,
    host: '127.0.0.1',
    shutdownTimeout: 500,
    ...websocket(app),
  });
  await handle.ready();

  const client = new WebSocket(`ws://127.0.0.1:${String(handle.port)}/async-error`);
  try {
    await new Promise<void>((resolve, reject) => {
      client.once('open', () => {
        resolve();
      });
      client.once('error', (error: Error) => {
        reject(error);
      });
    });

    const code = await new Promise<number>((resolve) => {
      client.once('close', (value: number) => {
        resolve(value);
      });
    });

    expect(code).toBe(1011);
  } finally {
    client.terminate();
    await handle.shutdown();
  }
});
