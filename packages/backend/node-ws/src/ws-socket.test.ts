import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { SEND_BACKPRESSURED, SEND_CLOSED, SEND_OK } from '@angarika/backend-core';
import { WsSocket } from './ws-socket.js';

/**
 * Юнит-тест батчинга: подставной ws с cork/uncork. Тестам можно опираться
 * на внутренности — это их законная территория.
 */
class FakeWebSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: (string | Uint8Array)[] = [];
  corked = false;
  corkCount = 0;
  uncorkCount = 0;
  closed: { code: number; reason: string } | null = null;

  readonly #handlers = new Map<string, (...args: never[]) => void>();
  readonly _socket:
    | {
        cork: () => void;
        uncork: () => void;
      }
    | undefined;

  constructor(withSocket = true) {
    this._socket = withSocket
      ? {
          cork: (): void => {
            this.corked = true;
            this.corkCount += 1;
          },
          uncork: (): void => {
            this.corked = false;
            this.uncorkCount += 1;
          },
        }
      : undefined;
  }

  on(event: string, handler: (...args: never[]) => void): void {
    this.#handlers.set(event, handler);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
    this.bufferedAmount += 1;
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

function makeSocket(
  withCork = true,
  options: {
    backpressureLimit?: number;
    backpressureHardLimit?: number;
    batching?: boolean;
  } = {},
): { fake: FakeWebSocket; socket: WsSocket } {
  const fake = new FakeWebSocket(withCork);

  return { fake, socket: new WsSocket(fake as unknown as WebSocket, options) };
}

describe('WsSocket: батчинг записи', () => {
  it('синхронный цикл send — один cork, flush на микротаске', async () => {
    const { fake, socket } = makeSocket();

    socket.send('a');
    socket.send('b');
    socket.send('c');

    expect(fake.corkCount).toBe(1);
    expect(fake.uncorkCount).toBe(0);
    expect(fake.sent).toHaveLength(3);

    await Promise.resolve();

    expect(fake.uncorkCount).toBe(1);
  });

  it('send в разных тиках — отдельные окна', async () => {
    const { fake, socket } = makeSocket();

    socket.send('a');
    await Promise.resolve();
    socket.send('b');

    expect(fake.corkCount).toBe(2);
    expect(fake.uncorkCount).toBe(1);
  });

  it('close сбрасывает отложенные записи до close-фрейма', () => {
    const { fake, socket } = makeSocket();

    socket.send('a');
    socket.send('b');
    socket.close(1000, 'bye');

    expect(fake.uncorkCount).toBe(1);
    expect(fake.closed).toEqual({ code: 1000, reason: 'bye' });
  });

  it('без cork в сокете батчинг выключен и send не падает', () => {
    const { fake, socket } = makeSocket(false);

    expect(socket.send('a')).toBe(SEND_OK);
    expect(fake.sent).toEqual(['a']);
    expect(fake.corkCount).toBe(0);
  });

  it('batching: false отключает cork', () => {
    const { fake, socket } = makeSocket(true, { batching: false });

    socket.send('a');

    expect(fake.corkCount).toBe(0);
  });

  it('backpressure во время cork сбрасывает окно', () => {
    const { fake, socket } = makeSocket(true, { backpressureLimit: 0 });

    expect(socket.send('a')).toBe(SEND_BACKPRESSURED);
    expect(fake.uncorkCount).toBe(1);
  });

  it('жёсткий лимит закрывает медленный сокет кодом 1013', () => {
    const { fake, socket } = makeSocket(true, {
      backpressureLimit: 10,
      backpressureHardLimit: 100,
    });

    fake.bufferedAmount = 150;

    expect(socket.send('a')).toBe(SEND_CLOSED);
    expect(fake.closed).toEqual({ code: 1013, reason: 'backpressure' });
  });

  it('close reason усекается до 123 байт по code points', () => {
    const { fake, socket } = makeSocket();
    const reason = `😀${'я'.repeat(200)}`;

    socket.close(1000, reason);

    const sent = fake.closed?.reason ?? '';
    expect(Buffer.byteLength(sent, 'utf8')).toBeLessThanOrEqual(123);
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(sent))).not.toThrow();
  });
});
