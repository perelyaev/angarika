import { nullLogger, type LoggerPort, type SocketLike } from '@angarika/backend-core';
import { createLocalBroker, type BrokerPort } from './broker.js';

export interface HubOptions {
  /** По умолчанию — LocalBroker: «не настроил — работает». */
  broker?: BrokerPort;
  logger?: LoggerPort;
}

export interface Hub {
  join(room: string, socket: SocketLike): void;
  leave(room: string, socket: SocketLike): void;
  /** Сырой текст: формат события — конвенция приложения, не hub'а. */
  broadcast(room: string, data: string): void;
  rooms(): string[];
  size(room: string): number;
}

/**
 * Комнаты поверх SocketLike. Авто-leave — через onDispose, а не таймеры:
 * сокет закрылся — участник ушёл.
 */
export function createHub(options: HubOptions = {}): Hub {
  const broker = options.broker ?? createLocalBroker();
  const logger = options.logger ?? nullLogger;

  const rooms = new Map<string, Set<SocketLike>>();
  const memberships = new Map<SocketLike, Set<string>>();
  const subscriptions = new Map<string, () => void>();

  const channelOf = (room: string): string => `hub:${room}`;

  function join(room: string, socket: SocketLike): void {
    let members = rooms.get(room);
    if (members === undefined) {
      members = new Set();
      rooms.set(room, members);
    }
    if (members.has(socket)) return;

    members.add(socket);

    let own = memberships.get(socket);
    if (own === undefined) {
      own = new Set();
      memberships.set(socket, own);
      // Первое вступление: сокет получает подписку на собственное закрытие.
      socket.onDispose(() => {
        leaveAll(socket);
      });
    }
    own.add(room);

    if (!subscriptions.has(room)) {
      subscriptions.set(
        room,
        broker.subscribe(channelOf(room), (message) => {
          deliver(room, message);
        }),
      );
    }

    logger.debug('hub.join', {
      room,
      socketId: socket.id,
      members: members.size,
      channel: 'ws',
    });
  }

  function leave(room: string, socket: SocketLike): void {
    const members = rooms.get(room);
    if (!members?.has(socket)) return;

    members.delete(socket);
    memberships.get(socket)?.delete(room);

    if (members.size === 0) {
      rooms.delete(room);
      subscriptions.get(room)?.();
      subscriptions.delete(room);
    }

    logger.debug('hub.leave', { room, socketId: socket.id, channel: 'ws' });
  }

  function leaveAll(socket: SocketLike): void {
    const own = memberships.get(socket);
    memberships.delete(socket);
    if (own === undefined) return;

    for (const room of own) leave(room, socket);
  }

  function deliver(room: string, message: string): void {
    const members = rooms.get(room);
    if (members === undefined) return;

    for (const socket of members) socket.send(message);
  }

  return {
    join,
    leave,

    broadcast(room: string, data: string): void {
      broker.publish(channelOf(room), data);
    },

    rooms(): string[] {
      return [...rooms.keys()];
    },

    size(room: string): number {
      return rooms.get(room)?.size ?? 0;
    },
  };
}
