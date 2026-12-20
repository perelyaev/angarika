import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '@angarika/core';

/** Соединение так, как его видит клиент: отправка, приём, закрытие. */
export interface WsConnectionLike {
  send(data: string | Uint8Array): Promise<void>;
  nextMessage(): Promise<string | Uint8Array>;
  close(code?: number, reason?: string): Promise<void>;
  /** Разрешается один раз — когда соединение закрыто. */
  readonly closed: Promise<{ code: number; reason: string }>;
}

export interface WsTransportHarness {
  /** Бросает, если апгрейд отклонён. */
  connect(path: string): Promise<WsConnectionLike>;
  close?(): Promise<void>;
}

export type WsTransportFactory = (app: App) => WsTransportHarness | Promise<WsTransportHarness>;

const MESSAGE_TIMEOUT_MS = 5_000;

/** Фикстура приложения: маршруты, которые ожидает сьют. */
export function createWebSocketContractApp(): App {
  return createApp()
    .ws('/contract/echo', (socket) => {
      socket.onMessage((data) => {
        socket.send(data);
      });
    })
    .ws('/contract/server-close', (socket) => {
      socket.onMessage(() => {
        socket.close(4000, 'server-bye');
      });
    });
}

/**
 * Общий контракт WebSocket-транспорта: апгрейд, текстовые и бинарные кадры,
 * закрытие по инициативе сервера и отказ на неизвестном маршруте.
 */
export function describeWebSocketTransportContract(
  label: string,
  factory: WsTransportFactory,
): void {
  describe(`WebSocket transport contract: ${label}`, () => {
    let harness: WsTransportHarness | undefined;

    beforeEach(async () => {
      harness = await factory(createWebSocketContractApp());
    });

    afterEach(async () => {
      await harness?.close?.();
      harness = undefined;
    });

    it('текстовый кадр возвращается без искажений', async () => {
      const connection = await requireHarness(harness).connect('/contract/echo');
      await connection.send('привет, сокет');
      await expect(withTimeout(connection.nextMessage())).resolves.toBe('привет, сокет');
      await connection.close(1000, 'done');
    });

    it('бинарный кадр возвращается байт-в-байт', async () => {
      const connection = await requireHarness(harness).connect('/contract/echo');
      const payload = new Uint8Array([0, 1, 2, 255, 16]);
      await connection.send(payload);
      const received = await withTimeout(connection.nextMessage());
      const bytes = received instanceof Uint8Array ? [...received] : received;
      expect(bytes).toEqual([...payload]);
      await connection.close(1000, 'done');
    });

    it('сервер закрывает соединение своим кодом и причиной', async () => {
      const connection = await requireHarness(harness).connect('/contract/server-close');
      await connection.send('close-me');
      await expect(withTimeout(connection.closed)).resolves.toEqual({
        code: 4000,
        reason: 'server-bye',
      });
    });

    it('неизвестный маршрут отклоняет апгрейд', async () => {
      await expect(requireHarness(harness).connect('/contract/missing')).rejects.toThrow(
        /upgrade rejected/,
      );
    });
  });
}

function requireHarness(harness: WsTransportHarness | undefined): WsTransportHarness {
  if (harness === undefined) throw new Error('WS harness не создан');
  return harness;
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('WS contract: сообщение не пришло за 5 с'));
    }, MESSAGE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
