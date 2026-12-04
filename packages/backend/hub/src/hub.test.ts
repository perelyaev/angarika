import { describe, expect, it } from 'vitest';
import { createApp, requireAuth, type LoggerPort, type RequestLike } from '@angarika/backend-core';
import { MemorySocket, MemoryTransport } from '@angarika/backend-testing';
import { createLocalBroker } from './broker.js';
import { createHub } from './hub.js';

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
});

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
