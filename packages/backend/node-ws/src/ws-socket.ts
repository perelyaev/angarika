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
  /**
   * Интервал опроса буфера. Внутренняя деталь, не контракт: менять можно
   * без semver-изменений, менять поведение «drain» — нельзя.
   */
  static readonly #DRAIN_POLL_INTERVAL_MS = 10;

  readonly id: string;
  readonly data = new Map<string, unknown>();

  readonly #ws: WebSocket;
  readonly #limit: number;

  #messageHandler: ((data: string | Uint8Array) => void) | undefined;
  #errorHandler: ((error: Error) => void) | undefined;
  #closeHandler: ((code: number, reason: string) => void) | undefined;
  #drainHandler: (() => void) | undefined;
  #drainTimer: ReturnType<typeof setTimeout> | undefined;
  /** Был ли SEND_BACKPRESSURED с момента последнего опустошения буфера. */
  #backpressured = false;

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
      this.#stopTimer();
      this.#backpressured = false;
      this.#closeHandler?.(code, reason.toString());
    });
  }

  get bufferedAmount(): number {
    return this.#ws.bufferedAmount;
  }

  send(data: string | Uint8Array): SendStatus {
    if (this.#ws.readyState !== WS_OPEN) return SEND_CLOSED;

    this.#ws.send(data);

    if (this.#ws.bufferedAmount <= this.#limit) {
      // Буфер осушен, а подписки нет — эпизод backpressure закончился сам.
      // Без сброса флаг «висел» бы до следующего onDrain и тот сработал бы
      // мгновенно спустя час, хотя переполнения уже нет.
      if (this.#drainHandler === undefined) this.#backpressured = false;
      return SEND_OK;
    }

    // Статус backpressure — единственное событие, после которого onDrain
    // имеет смысл: до переполнения «drain» не наступал.
    this.#backpressured = true;
    this.#watchDrain();
    return SEND_BACKPRESSURED;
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

    // До первого SEND_BACKPRESSURED подписка просто ждёт. Раньше onDrain,
    // зарегистрированный сразу после подключения, срабатывал на пустом
    // буфере, «сгорал» — и настоящее переполнение оставалось без watcher'а.
    if (this.#backpressured) this.#watchDrain();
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
   * Watcher активен только при реальном backpressure и одноразовый, как в контракте.
   */
  #watchDrain(): void {
    const handler = this.#drainHandler;
    if (!this.#backpressured || handler === undefined) return;

    if (this.#ws.bufferedAmount <= this.#limit) {
      this.#backpressured = false;
      this.#drainHandler = undefined;
      this.#stopTimer();
      handler();
      return;
    }

    if (this.#drainTimer !== undefined) return;

    this.#drainTimer = setTimeout(() => {
      this.#drainTimer = undefined;
      this.#watchDrain();
    }, WsSocket.#DRAIN_POLL_INTERVAL_MS);
  }

  #stopTimer(): void {
    if (this.#drainTimer === undefined) return;
    clearTimeout(this.#drainTimer);
    this.#drainTimer = undefined;
  }
}

function toBytes(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(Buffer.concat(data));
}
