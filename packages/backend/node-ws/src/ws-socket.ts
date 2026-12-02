import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';
import {
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  isValidCloseCode,
  type SendStatus,
  type SocketLike,
} from '@angarika/backend-core';

export interface WsSocketOptions {
  /** Порог буфера в байтах, после которого send() возвращает SEND_BACKPRESSURED. */
  backpressureLimit?: number;
}

const WS_OPEN = 1;
const WS_CLOSED = 3;

/**
 * SocketLike поверх ws.
 *
 * Подписки на сообщения/ошибки/закрытие вешаются один раз в конструкторе:
 * onMessage перезаписывает поле, а не добавляет второго слушателя — контракт
 * требует «последняя регистрация выигрывает».
 */
export class WsSocket implements SocketLike {
  readonly id: string;
  readonly data = new Map<string, unknown>();

  readonly #ws: WebSocket;
  readonly #limit: number;

  #messageHandler: ((data: string | Uint8Array) => void) | undefined;
  #errorHandler: ((error: Error) => void) | undefined;
  #closeHandler: ((code: number, reason: string) => void) | undefined;
  #drainHandler: (() => void) | undefined;
  #drainTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(ws: WebSocket, options: WsSocketOptions = {}) {
    this.#ws = ws;
    this.#limit = options.backpressureLimit ?? 1024 * 1024;
    this.id = randomUUID();

    ws.on('message', (data: RawData, isBinary: boolean) => {
      const bytes = toBytes(data);
      this.#messageHandler?.(isBinary ? bytes : Buffer.from(bytes).toString('utf8'));
    });

    ws.on('error', (error: Error) => {
      this.#errorHandler?.(error);
    });

    ws.on('close', (code: number, reason: Buffer) => {
      this.#closeHandler?.(code, reason.toString());
    });
  }

  get bufferedAmount(): number {
    return this.#ws.bufferedAmount;
  }

  send(data: string | Uint8Array): SendStatus {
    if (this.#ws.readyState !== WS_OPEN) return SEND_CLOSED;

    this.#ws.send(data);

    return this.#ws.bufferedAmount > this.#limit ? SEND_BACKPRESSURED : SEND_OK;
  }

  close(code = 1000, reason = ''): void {
    if (!isValidCloseCode(code)) {
      throw new TypeError(`Недопустимый код закрытия: ${String(code)}`);
    }

    if (this.#ws.readyState === WS_CLOSED) return;

    this.#ws.close(code, reason);
  }

  onDrain(handler: () => void): void {
    this.#drainHandler = handler;
    this.#watchDrain();
  }

  onMessage(handler: (data: string | Uint8Array) => void): void {
    this.#messageHandler = handler;
  }

  onError(handler: (error: Error) => void): void {
    this.#errorHandler = handler;
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.#closeHandler = handler;
  }

  /**
   * У ws нет события drain, поэтому ждём опустошения буфера опросом.
   * Подписка одноразовая, как в контракте.
   */
  #watchDrain(): void {
    const handler = this.#drainHandler;
    if (handler === undefined) return;

    if (this.#ws.bufferedAmount <= this.#limit) {
      this.#drainHandler = undefined;
      handler();
      return;
    }

    if (this.#drainTimer !== undefined) return;

    this.#drainTimer = setTimeout(() => {
      this.#drainTimer = undefined;
      this.#watchDrain();
    }, 10);
  }
}

function toBytes(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(Buffer.concat(data));
}
