import { createLocalBroker, type BrokerPort } from './broker.js';
import {
  nullLogger,
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  type LoggerPort,
  type SendStatus,
  type SocketLike,
} from './port.js';

export interface HubHistoryRecord {
  seq: number;
  at: number;
  data: string;
}

/**
 * Структурный минимум `StoragePort`, нужный hub для истории.
 *
 * Hub не зависит от `@angarika/db` в рантайме: подходит любой адаптер с
 * этими методами (memory/SQLite из `@angarika/db`, собственный).
 */
export interface HubStoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, options?: { readonly ttlMs?: number }): Promise<void>;
  keys(prefix?: string): Promise<readonly string[]>;
}

export interface HubOptions {
  /** По умолчанию — LocalBroker: «не настроил — работает». */
  broker?: BrokerPort;
  logger?: LoggerPort;
  /** Без storage история выключена: history() возвращает []. */
  storage?: HubStoragePort;
  /** TTL записи истории; фактический механизм очистки. */
  historyTtlMs?: number;
  /** Ориентир для history(); не жёсткое кольцо — чистит TTL. */
  historyLimit?: number;
  /** Ошибка записи истории: не бросается в broadcast. */
  onHistoryError?: (error: unknown) => void;
  /**
   * Сокет принял сообщение, но его буфер переполнен (SEND_BACKPRESSURED).
   * Политику задаёт приложение (drop/close/очередь), hub только сообщает.
   */
  onBackpressured?: (info: BackpressureInfo) => void;
}

/** Факт переполнения буфера у участника комнаты. */
export interface BackpressureInfo {
  room: string;
  socketId: string;
  bufferedAmount: number;
}

export interface Hub {
  join(room: string, socket: SocketLike): void;
  leave(room: string, socket: SocketLike): void;
  /** Сырой текст: формат события — конвенция приложения, не hub'а. */
  broadcast(room: string, data: string): void;
  rooms(): string[];
  size(room: string): number;
  /** Последние записи комнаты в порядке seq; требует storage. */
  history(room: string, limit?: number): Promise<HubHistoryRecord[]>;
  /** Дождаться in-flight записей истории — для тестов и graceful shutdown. */
  drainHistory(): Promise<void>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const SEQ_WIDTH = 10;
const DEFAULT_HISTORY_LIMIT = 100;
const DEFAULT_HISTORY_TTL_MS = 24 * 60 * 60 * 1000;

const historyPrefix = (room: string): string => `hub:${encodeURIComponent(room)}:`;

const historyKey = (room: string, seq: number): string =>
  `${historyPrefix(room)}${String(seq).padStart(SEQ_WIDTH, '0')}`;

/**
 * Комнаты поверх SocketLike. Авто-leave — через onDispose, а не таймеры:
 * сокет закрылся — участник ушёл.
 *
 * История — opt-in и fire-and-forget: broadcast синхронный, seq выдаётся
 * до доставки, запись уходит в storage после. drainHistory() — для тестов
 * и graceful shutdown; падение процесса может потерять последние записи.
 */
export function createHub(options: HubOptions = {}): Hub {
  const broker = options.broker ?? createLocalBroker();
  const logger = options.logger ?? nullLogger;
  const storage = options.storage;
  const historyLimit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
  const historyTtlMs = options.historyTtlMs ?? DEFAULT_HISTORY_TTL_MS;

  if (!Number.isInteger(historyLimit) || historyLimit <= 0) {
    throw new RangeError('Hub: historyLimit должен быть положительным целым');
  }
  if (!Number.isFinite(historyTtlMs) || historyTtlMs <= 0) {
    throw new RangeError('Hub: historyTtlMs должен быть положительным числом');
  }

  const rooms = new Map<string, Set<SocketLike>>();
  const memberships = new Map<SocketLike, Set<string>>();
  const subscriptions = new Map<string, () => void>();
  const sequences = new Map<string, number>();
  const pendingWrites = new Set<Promise<void>>();

  const channelOf = (room: string): string => `hub:${room}`;

  const reportHistoryError = (room: string, error: unknown): void => {
    options.onHistoryError?.(error);
    logger.error('hub.history', { room, error: String(error), channel: 'ws' });
  };

  const nextSeq = (room: string): number => {
    const next = (sequences.get(room) ?? 0) + 1;

    // keys(prefix) сортирует лексикографически: ширина seq — часть ключа.
    if (next >= 10 ** SEQ_WIDTH) {
      throw new RangeError('Hub: sequence комнаты исчерпан');
    }

    sequences.set(room, next);
    return next;
  };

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

    // Итерация по Set переживает удаление текущего элемента, поэтому leaveAll
    // ниже безопасен: остальные участники комнаты сообщение всё равно получат.
    for (const socket of members) {
      let status: SendStatus;

      try {
        status = socket.send(message);
      } catch (error) {
        // Один упавший транспорт не должен лишать сообщения остальных:
        // сокет считается мёртвым и уходит из комнат немедленно.
        logger.error('hub.send', {
          room,
          socketId: socket.id,
          error: describeError(error),
          channel: 'ws',
        });
        leaveAll(socket);
        continue;
      }

      // SEND_CLOSED — сокет уже закрыт транспортом. Ждать onDispose нельзя:
      // между закрытием и событием он продолжает числиться участником и
      // получать рассылки в мёртвый сокет.
      if (status === SEND_CLOSED) {
        leaveAll(socket);
        continue;
      }

      // SEND_BACKPRESSURED — политика приложения (drop/close/очередь);
      // hub только сообщает факт, чтобы это можно было измерить.
      if (status === SEND_BACKPRESSURED) {
        logger.debug('hub.backpressure', {
          room,
          socketId: socket.id,
          buffered: socket.bufferedAmount,
          channel: 'ws',
        });

        try {
          options.onBackpressured?.({
            room,
            socketId: socket.id,
            bufferedAmount: socket.bufferedAmount,
          });
        } catch (error) {
          // Ошибка метрики не должна рвать доставку остальным.
          logger.error('hub.backpressure', { room, error: describeError(error), channel: 'ws' });
        }
      }
    }
  }

  return {
    join,
    leave,

    broadcast(room: string, data: string): void {
      const seq = storage === undefined ? 0 : nextSeq(room);

      // Доставка — сразу; запись истории не должна её ждать.
      broker.publish(channelOf(room), data);

      if (storage === undefined) return;

      let write: Promise<void>;

      try {
        write = storage.set(
          historyKey(room, seq),
          { seq, at: Date.now(), data } satisfies HubHistoryRecord,
          { ttlMs: historyTtlMs },
        );
      } catch (error) {
        reportHistoryError(room, error);
        return;
      }

      const tracked = write.then(
        () => {
          pendingWrites.delete(tracked);
        },
        (error: unknown) => {
          pendingWrites.delete(tracked);
          reportHistoryError(room, error);
        },
      );
      pendingWrites.add(tracked);
    },

    rooms(): string[] {
      return [...rooms.keys()];
    },

    size(room: string): number {
      return rooms.get(room)?.size ?? 0;
    },

    async history(room: string, limit = historyLimit): Promise<HubHistoryRecord[]> {
      if (storage === undefined) return [];

      if (!Number.isInteger(limit) || limit <= 0) {
        throw new RangeError('Hub: limit должен быть положительным целым');
      }

      const keys = await storage.keys(historyPrefix(room));
      const selected = keys.slice(-limit);
      const records = await Promise.all(selected.map((key) => storage.get<HubHistoryRecord>(key)));

      return records
        .filter((record): record is HubHistoryRecord => record !== undefined)
        .sort((a, b) => a.seq - b.seq);
    },

    async drainHistory(): Promise<void> {
      // Записи могут добавляться во время ожидания — цикл, не один Promise.all.
      while (pendingWrites.size > 0) {
        await Promise.all([...pendingWrites]);
      }
    },
  };
}
