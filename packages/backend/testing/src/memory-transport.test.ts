import { describe, expect, it } from 'vitest';
import {
  HttpError,
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  createApp,
  type RequestLike,
  type SocketLike,
} from '@angarika/backend-core';
import { MemoryTransport } from './memory-transport.js';

function upgradeRequest(path: string, headers: Record<string, string> = {}): RequestLike {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  const [pathname = '/'] = path.split('?');

  return {
    url: `http://localhost${path}`,
    pathname,
    method: 'GET',
    headers: {
      get: (name: string): string | null => normalized[name.toLowerCase()] ?? null,
      has: (name: string): boolean => normalized[name.toLowerCase()] !== undefined,
    },
    text: () => Promise.resolve(''),
  };
}

describe('MemoryTransport', () => {
  it('проходит полный путь апгрейда через middleware', async () => {
    const app = createApp();
    const seen: string[] = [];

    app.use(async (_ctx, next) => {
      seen.push('middleware');
      await next();
    });

    let handshakeRoom: string | null = null;
    app.ws('/chat/:room', (_socket: SocketLike, handshake) => {
      handshakeRoom = handshake.params.room ?? null;
    });

    const transport = new MemoryTransport(app);
    const result = await transport.upgrade(upgradeRequest('/chat/general'));

    expect(result.decision.type).toBe('accept');
    expect(result.socket).toBeDefined();
    expect(seen).toEqual(['middleware']);
    expect(handshakeRoom).toBe('general');
  });

  it('при 401 от middleware сокет не создаётся', async () => {
    const app = createApp();
    app.use(async (ctx, next) => {
      if (ctx.header('authorization') === null) throw new HttpError(401, 'Нет токена');
      await next();
    });
    app.ws('/chat', () => undefined);

    const transport = new MemoryTransport(app);
    const result = await transport.upgrade(upgradeRequest('/chat'));

    expect(result.decision.type).toBe('reject');
    expect(result.socket).toBeUndefined();
    if (result.decision.type === 'reject') {
      expect(result.decision.response.status).toBe(401);
    }
  });

  it('send после close возвращает SEND_CLOSED, без исключения', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));

    expect(socket?.send('первое')).toBe(SEND_OK);
    socket?.close();

    expect(socket?.send('после')).toBe(SEND_CLOSED);
  });

  it('backpressure: SEND_BACKPRESSURED, затем onDrain возвращает SEND_OK', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    let drained = 0;
    socket.onDrain(() => {
      drained += 1;
    });

    socket.enableBackpressure();
    expect(socket.send('раз')).toBe(SEND_BACKPRESSURED);
    expect(socket.bufferedAmount).toBeGreaterThan(0);

    socket.drain();
    expect(drained).toBe(1);
    expect(socket.send('два')).toBe(SEND_OK);
  });

  it('доставляет текстовые и бинарные сообщения', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    const received: (string | Uint8Array)[] = [];
    socket.onMessage((data) => {
      received.push(data);
    });

    socket.emitMessage('привет');
    socket.emitMessage(new Uint8Array([1, 2, 3]));

    expect(received).toHaveLength(2);
    expect(received[0]).toBe('привет');
    expect(received[1]).toBeInstanceOf(Uint8Array);
  });

  it('закрытие клиентом доходит до onClose', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    const closes: [number, string][] = [];
    socket.onClose((code, reason) => {
      closes.push([code, reason]);
    });

    socket.remoteClose(1001, 'going away');

    expect(closes).toEqual([[1001, 'going away']]);
  });

  it('пропажа клиента: onError, затем onClose', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    const events: string[] = [];
    socket.onError(() => {
      events.push('error');
    });
    socket.onClose((code) => {
      events.push(`close:${String(code)}`);
    });

    socket.simulateDrop();

    expect(events).toEqual(['error', 'close:1006']);
  });

  it('close() внутри onMessage: второе сообщение не доставляется', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    const received: string[] = [];
    socket.onMessage((data) => {
      received.push(String(data));
      socket.close();
    });

    socket.emitMessage('первое');
    socket.emitMessage('второе');

    expect(received).toEqual(['первое']);
    expect(socket.send('после')).toBe(SEND_CLOSED);
  });

  it('onMessage перезаписывается, а не накапливается', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    const calls: string[] = [];
    socket.onMessage(() => {
      calls.push('first');
    });
    socket.onMessage(() => {
      calls.push('second');
    });

    socket.emitMessage('x');

    expect(calls).toEqual(['second']);
  });

  it('onDispose срабатывает при закрытии и не мешает onClose', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    let disposed = 0;
    let closed = 0;
    socket.onDispose(() => {
      disposed += 1;
    });
    socket.onClose(() => {
      closed += 1;
    });

    socket.remoteClose();

    expect(disposed).toBe(1);
    expect(closed).toBe(1);
  });

  it('onDrain до drain() не срабатывает', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    let drained = 0;
    socket.onDrain(() => {
      drained += 1;
    });

    expect(drained).toBe(0);

    socket.drain();
    expect(drained).toBe(1);
  });

  it('onDrain: два эпизода с перерегистрацией', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    let drained = 0;

    socket.enableBackpressure();
    expect(socket.send('a')).toBe(SEND_BACKPRESSURED);
    socket.onDrain(() => {
      drained += 1;
    });
    socket.drain();
    expect(drained).toBe(1);

    // Второй эпизод: подписка перерегистрируется, контракт не накапливает.
    socket.enableBackpressure();
    expect(socket.send('b')).toBe(SEND_BACKPRESSURED);
    socket.onDrain(() => {
      drained += 1;
    });
    socket.drain();
    expect(drained).toBe(2);
  });

  it('remoteClose дропает неотправленную очередь', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));
    if (socket === undefined) throw new Error('сокет не создан');

    socket.enableBackpressure();
    expect(socket.send('в буфере')).toBe(SEND_BACKPRESSURED);
    expect(socket.sent).toHaveLength(1);

    socket.remoteClose();

    expect(socket.sent).toHaveLength(0);
    expect(socket.bufferedAmount).toBe(0);
    expect(socket.send('после')).toBe(SEND_CLOSED);
  });

  it('невалидный код закрытия — TypeError', async () => {
    const app = createApp().ws('/chat', () => undefined);
    const transport = new MemoryTransport(app);
    const { socket } = await transport.upgrade(upgradeRequest('/chat'));

    expect(() => socket?.close(1234)).toThrow(TypeError);
  });
});
