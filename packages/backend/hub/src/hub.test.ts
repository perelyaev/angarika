import { describe, expect, it } from 'vitest';
import {
  createApp,
  requireAuth,
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  type LoggerPort,
  type RequestLike,
  type SendStatus,
  type SocketLike,
} from '@angarika/backend-core';
import { createMemoryStorage } from '@angarika/backend-storage';
import { MemorySocket, MemoryTransport } from '@angarika/backend-testing';
import { createLocalBroker } from './broker.js';
import { createHub, type BackpressureInfo } from './hub.js';

describe('hub', () => {
  it('broadcast доходит только до участников комнаты', () => {
    const hub = createHub();
    const a = new MemorySocket('a');
    const b = new MemorySocket('b');
    const c = new MemorySocket('c');

    hub.join('room', a);
    hub.join('room', b);
    hub.broadcast('room', 'привет');

    expect(a.sent).toEqual(['привет']);
    expect(b.sent).toEqual(['привет']);
    expect(c.sent).toEqual([]);
  });

  it('leave исключает из комнаты, size и rooms отражают состав', () => {
    const hub = createHub();
    const a = new MemorySocket('a');
    const b = new MemorySocket('b');

    hub.join('room', a);
    hub.join('room', b);
    expect(hub.size('room')).toBe(2);
    expect(hub.rooms()).toEqual(['room']);

    hub.leave('room', a);
    hub.broadcast('room', 'x');

    expect(a.sent).toEqual([]);
    expect(b.sent).toEqual(['x']);
    expect(hub.size('room')).toBe(1);
  });

  it('авто-leave: закрытие сокета убирает его из всех комнат', () => {
    const hub = createHub();
    const a = new MemorySocket('a');
    const b = new MemorySocket('b');

    hub.join('room1', a);
    hub.join('room2', a);
    hub.join('room1', b);

    a.remoteClose();

    expect(hub.size('room1')).toBe(1);
    expect(hub.size('room2')).toBe(0);
    expect(hub.rooms()).toEqual(['room1']);

    hub.broadcast('room1', 'x');
    expect(b.sent).toEqual(['x']);
  });

  it('без storage history пустая', async () => {
    const hub = createHub();

    await expect(hub.history('room')).resolves.toEqual([]);
    await expect(hub.drainHistory()).resolves.toBeUndefined();
  });

  it('history: seq и порядок после drainHistory', async () => {
    const storage = createMemoryStorage();
    const hub = createHub({ storage });

    hub.broadcast('room', 'one');
    hub.broadcast('room', 'two');
    hub.broadcast('room', 'three');
    await hub.drainHistory();

    const records = await hub.history('room');

    expect(records.map((record) => record.seq)).toEqual([1, 2, 3]);
    expect(records.map((record) => record.data)).toEqual(['one', 'two', 'three']);
    await expect(hub.history('room', 2)).resolves.toEqual(records.slice(1));
  });

  it('history изолирована по комнатам', async () => {
    const storage = createMemoryStorage();
    const hub = createHub({ storage });

    hub.broadcast('a', 'one');
    hub.broadcast('b', 'two');
    await hub.drainHistory();

    await expect(hub.history('a')).resolves.toMatchObject([{ data: 'one' }]);
    await expect(hub.history('b')).resolves.toMatchObject([{ data: 'two' }]);
  });

  it('ошибка записи истории не летит из broadcast, а идёт в onHistoryError', async () => {
    const storage = createMemoryStorage();
    const errors: unknown[] = [];
    storage.set = () => Promise.reject(new Error('boom'));
    const hub = createHub({
      storage,
      onHistoryError: (error) => {
        errors.push(error);
      },
    });

    expect(() => {
      hub.broadcast('room', 'x');
    }).not.toThrow();
    await hub.drainHistory();

    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('boom');
  });

  it('пропажа клиента (drop) тоже убирает из комнат', () => {
    const hub = createHub();
    const a = new MemorySocket('a');

    hub.join('room', a);
    a.simulateDrop();

    expect(hub.size('room')).toBe(0);
  });

  it('общий брокер: broadcast виден второй «ноде» с тем же broker', () => {
    const broker = createLocalBroker();
    const hubA = createHub({ broker });
    const hubB = createHub({ broker });

    const a = new MemorySocket('a');
    const b = new MemorySocket('b');

    hubA.join('room', a);
    hubB.join('room', b);

    hubA.broadcast('room', 'cross-node');

    expect(a.sent).toEqual(['cross-node']);
    expect(b.sent).toEqual(['cross-node']);
  });

  it('один сокет в двух комнатах получает broadcast из обеих', () => {
    const hub = createHub();
    const a = new MemorySocket('a');

    hub.join('room1', a);
    hub.join('room2', a);

    hub.broadcast('room1', 'one');
    hub.broadcast('room2', 'two');

    expect(a.sent).toEqual(['one', 'two']);
    expect(hub.size('room1')).toBe(1);
    expect(hub.size('room2')).toBe(1);
  });

  it('повторный join в ту же комнату идемпотентен', () => {
    const hub = createHub();
    const a = new MemorySocket('a');

    hub.join('room', a);
    hub.join('room', a);
    hub.broadcast('room', 'x');

    expect(hub.size('room')).toBe(1);
    expect(a.sent).toEqual(['x']);
  });

  it('порядок сообщений сохраняется', () => {
    const hub = createHub();
    const a = new MemorySocket('a');

    hub.join('room', a);
    hub.broadcast('room', '1');
    hub.broadcast('room', '2');

    expect(a.sent).toEqual(['1', '2']);
  });

  it('join/leave логируются на debug с channel ws', () => {
    const entries: { message: string; fields?: Record<string, unknown> }[] = [];
    const logger: LoggerPort = {
      debug: (message, fields) => {
        entries.push(fields === undefined ? { message } : { message, fields: { ...fields } });
      },
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };

    const hub = createHub({ logger });
    const a = new MemorySocket('a');

    hub.join('room', a);
    hub.leave('room', a);

    expect(entries[0]).toMatchObject({
      message: 'hub.join',
      fields: { channel: 'ws', room: 'room' },
    });
    expect(entries[1]).toMatchObject({ message: 'hub.leave', fields: { channel: 'ws' } });
  });

  it('WS-auth: guards на upgrade, сокет в комнате только с токеном', async () => {
    const hub = createHub();
    const app = createApp({
      auth: { verify: (token) => (token === 'good' ? { id: 'u1' } : null) },
    }).ws('/chat', {
      guards: [requireAuth()],
      handler: (socket) => {
        hub.join('room', socket);
      },
    });

    const transport = new MemoryTransport(app);

    const denied = await transport.upgrade(upgradeRequest('/chat'));
    expect(denied.socket).toBeUndefined();

    const accepted = await transport.upgrade(
      upgradeRequest('/chat', { authorization: 'Bearer good' }),
    );
    expect(accepted.socket).toBeDefined();
    expect(hub.size('room')).toBe(1);

    hub.broadcast('room', 'hi');
    expect(accepted.socket?.sent).toEqual(['hi']);
  });
  it('SEND_CLOSED убирает сокет из комнат немедленно, не дожидаясь dispose', () => {
    const hub = createHub();
    const closed = stubSocket('closed', SEND_CLOSED);
    const alive = stubSocket('alive');

    hub.join('room', closed);
    hub.join('room', alive);

    hub.broadcast('room', 'first');

    // Попытка доставки была, но сокет уже мёртв — он выбывает сразу.
    expect(closed.sent).toEqual(['first']);
    expect(hub.size('room')).toBe(1);
    expect(alive.sent).toEqual(['first']);

    hub.broadcast('room', 'second');

    expect(closed.sent).toEqual(['first']);
    expect(alive.sent).toEqual(['first', 'second']);
  });

  it('исключение send не рвёт доставку остальным участникам', () => {
    const hub = createHub();
    const broken = stubSocket('broken', SEND_OK, { throwOnSend: true });
    const alive = stubSocket('alive');

    hub.join('room', broken);
    hub.join('room', alive);

    expect(() => {
      hub.broadcast('room', 'x');
    }).not.toThrow();

    expect(alive.sent).toEqual(['x']);
    expect(hub.size('room')).toBe(1);
  });

  it('SEND_BACKPRESSURED уходит в onBackpressured, доставка продолжается', () => {
    const events: BackpressureInfo[] = [];
    const hub = createHub({
      onBackpressured: (info) => {
        events.push(info);
      },
    });
    const slow = stubSocket('slow', SEND_BACKPRESSURED);
    const fast = stubSocket('fast');

    hub.join('room', slow);
    hub.join('room', fast);
    hub.broadcast('room', 'x');

    expect(events).toEqual([{ room: 'room', socketId: 'slow', bufferedAmount: 7 }]);
    expect(fast.sent).toEqual(['x']);
    // Backpressure — не повод выкидывать из комнаты: политика у приложения.
    expect(hub.size('room')).toBe(2);
  });

  it('ошибка onBackpressured не рвёт доставку', () => {
    const hub = createHub({
      onBackpressured: () => {
        throw new Error('метрика упала');
      },
    });
    const slow = stubSocket('slow', SEND_BACKPRESSURED);
    const alive = stubSocket('alive');

    hub.join('room', slow);
    hub.join('room', alive);

    expect(() => {
      hub.broadcast('room', 'x');
    }).not.toThrow();

    expect(alive.sent).toEqual(['x']);
  });
});

interface StubOptions {
  throwOnSend?: boolean;
}

interface StubSocket extends SocketLike {
  readonly sent: string[];
  readonly bufferedAmount: number;
}

/**
 * Сокет-заглушка с управляемым статусом send. MemorySocket умеет закрываться
 * через close(), но здесь нужен именно «мёртвый» сокет без dispose-события —
 * так воспроизводится разрыв между SEND_CLOSED и onDispose.
 */
function stubSocket(
  id: string,
  status: SendStatus = SEND_OK,
  options: StubOptions = {},
): StubSocket {
  const sent: string[] = [];

  return {
    id,
    data: new Map<string, unknown>(),
    bufferedAmount: 7,
    sent,
    send(data): SendStatus {
      if (options.throwOnSend === true) throw new Error('send failed');
      sent.push(String(data));
      return status;
    },
    close: () => undefined,
    onDrain: () => undefined,
    onMessage: () => undefined,
    onError: () => undefined,
    onClose: () => undefined,
    onDispose: () => undefined,
  };
}

function upgradeRequest(path: string, headers: Record<string, string> = {}): RequestLike {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );

  return {
    url: `http://localhost${path}`,
    pathname: path,
    method: 'GET',
    headers: {
      get: (name: string): string | null => normalized[name.toLowerCase()] ?? null,
      has: (name: string): boolean => normalized[name.toLowerCase()] !== undefined,
    },
    text: () => Promise.resolve(''),
  };
}
