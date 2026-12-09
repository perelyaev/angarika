import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';
import {
  nullLogger,
  SEND_BACKPRESSURED,
  SEND_CLOSED,
  SEND_OK,
  isValidCloseCode,
  type LoggerPort,
  type SendStatus,
  type SocketLike,
} from '@angarika/core';

export interface WsSocketOptions {
  /** Порог буфера в байтах, после которого send() возвращает SEND_BACKPRESSURED. */
  backpressureLimit?: number;
  /**
   * Жёсткий потолок буфера: при превышении сокет закрывается кодом 1013.
   * Без него медленный клиент держит память вечно.
   */
  backpressureHardLimit?: number;
  /** Батчинг записей через cork/uncork. По умолчанию включён, если сокет умеет. */
  batching?: boolean;
  /** Логгер приложения: WS-события идут тем же портом. */
  logger?: LoggerPort;
}

const DEFAULT_BACKPRESSURE_LIMIT = 64 * 1024;
const DEFAULT_BACKPRESSURE_HARD_LIMIT = 1024 * 1024;

const WS_OPEN = 1;
const WS_CLOSED = 3;

/** Текущий внутренний сокет ws: cork/uncork объединяют записи в меньше writev. */
interface CorkableSocket {
  cork(): void;
  uncork(): void;
}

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

  /** Досрочный flush, чтобы cork-окно не копило больше этого. */
  static readonly #BATCH_FLUSH_BYTES = 32 * 1024;

  readonly id: string;
  readonly data = new Map<string, unknown>();

  readonly #ws: WebSocket;
  readonly #limit: number;
  readonly #hardLimit: number;
  /** null — сокет не умеет cork/uncork: батчинг выключен, поведение как раньше. */
  readonly #cork: CorkableSocket | null;
  readonly #logger: LoggerPort;
  #corked = false;

  #messageHandler: ((data: string | Uint8Array) => void) | undefined;
  #errorHandler: ((error: Error) => void) | undefined;
  #closeHandler: ((code: number, reason: string) => void) | undefined;
  #drainHandler: (() => void) | undefined;
  #drainTimer: ReturnType<typeof setTimeout> | undefined;
  #disposeHandlers: (() => void)[] = [];
  /** Был ли SEND_BACKPRESSURED с момента последнего опустошения буфера. */
  #backpressured = false;

  constructor(ws: WebSocket, options: WsSocketOptions = {}) {
    this.#ws = ws;
    this.#limit = options.backpressureLimit ?? DEFAULT_BACKPRESSURE_LIMIT;
    this.#hardLimit = options.backpressureHardLimit ?? DEFAULT_BACKPRESSURE_HARD_LIMIT;

    if (this.#hardLimit <= this.#limit) {
      throw new RangeError('WsSocket: backpressureHardLimit должен быть больше soft-лимита');
    }

    this.id = randomUUID();
    this.#logger = options.logger ?? nullLogger;
    this.#cork = options.batching === false ? null : corkOf(ws);

    ws.on('message', (data: RawData, isBinary: boolean) => {
      const bytes = toBytes(data);
      const handler = this.#messageHandler;

      if (handler === undefined) return;

      try {
        // ws уже отдаёт Buffer для текстового кадра: Buffer.from(bytes)
        // делал лишнюю копию на каждом сообщении. Для ArrayBuffer/Buffer[]
        // копия остаётся неизбежной.
        handler(
          isBinary
            ? bytes
            : Buffer.isBuffer(data)
              ? data.toString('utf8')
              : Buffer.from(bytes).toString('utf8'),
        );
      } catch (error) {
        // Ошибка одного сообщения не роняет процесс и не рвёт сокет:
        // контракт — отдать её в onError, как у транспорта.
        this.#reportError(error);
      }
    });

    ws.on('error', (error: Error) => {
      this.#reportError(error);
    });

    ws.on('close', (code: number, reason: Buffer) => {
      this.#flush();
      this.#stopTimer();
      this.#backpressured = false;
      this.#dispose();
      this.#logger.debug('ws.close', { code });
      this.#closeHandler?.(code, reason.toString());
    });
  }

  get bufferedAmount(): number {
    return this.#ws.bufferedAmount;
  }

  send(data: string | Uint8Array): SendStatus {
    if (this.#ws.readyState !== WS_OPEN) return SEND_CLOSED;

    if (this.#ws.bufferedAmount >= this.#hardLimit) {
      this.#closeForBackpressure(this.#ws.bufferedAmount);
      return SEND_CLOSED;
    }

    // Cork-first: записи в пределах синхронного сегмента копятся в буфере
    // сокета и уходят меньшим числом writev. bufferedAmount считает очередь
    // ws, но не cork-окно net.Socket (до 32 KiB), поэтому ниже есть flush
    // по порогу.
    this.#corkBatch();
    this.#ws.send(data);

    const buffered = this.#ws.bufferedAmount;

    // Порог: не копим больше окна, даже если backpressure ещё не наступил.
    if (buffered > WsSocket.#BATCH_FLUSH_BYTES) this.#flush();

    if (buffered >= this.#hardLimit) {
      this.#closeForBackpressure(buffered);
      return SEND_CLOSED;
    }

    if (buffered <= this.#limit) {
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
    this.#flush();
    this.#logger.debug('ws.backpressure', { buffered });
    return SEND_BACKPRESSURED;
  }

  #closeForBackpressure(buffered: number): void {
    // Недоставленные сообщения этого клиента теряются: это честная цена
    // ограниченной памяти, а не регресс относительно бесконечного буфера.
    this.#logger.warn('ws.backpressure.hard', { buffered });
    this.#flush();
    this.#ws.close(1013, 'backpressure');
  }

  close(code = 1000, reason = ''): void {
    if (!isValidCloseCode(code)) {
      throw new TypeError(`Недопустимый код закрытия: ${String(code)}`);
    }

    if (this.#ws.readyState === WS_CLOSED) return;

    // Отложенные записи уходят до close-фрейма: очередь не теряется.
    this.#flush();
    this.#ws.close(code, truncateCloseReason(reason));
  }

  /**
   * Открывает cork-окно на синхронный сегмент.
   *
   * Окно закрывается микротаской: цикл send в хендлере — один flush,
   * `await` разрывает окно (это контрактное поведение, см. ws-contract.md).
   */
  #corkBatch(): void {
    if (this.#cork === null || this.#corked) return;

    this.#corked = true;
    this.#cork.cork();
    queueMicrotask(() => {
      this.#flush();
    });
  }

  #flush(): void {
    if (!this.#corked) return;

    this.#corked = false;

    try {
      this.#cork?.uncork();
    } catch {
      // Сокет уже закрыт — uncork не нужен, записи некуда доставлять.
    }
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

  onDispose(handler: () => void): void {
    this.#disposeHandlers.push(handler);
  }

  #reportError(error: unknown): void {
    const normalized = error instanceof Error ? error : new Error(String(error));
    this.#logger.error('ws.error', { error: normalized.message });

    try {
      this.#errorHandler?.(normalized);
    } catch (handlerError) {
      // Ошибка подписчика onError не должна превращаться в uncaught.
      this.#logger.error('ws.error.handler', {
        error: handlerError instanceof Error ? handlerError.message : String(handlerError),
      });
    }
  }

  #dispose(): void {
    const handlers = this.#disposeHandlers;
    this.#disposeHandlers = [];

    for (const handler of handlers) {
      try {
        handler();
      } catch {
        // Ошибка подписчика жизненного цикла не должна ломать закрытие.
      }
    }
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
    this.#drainTimer.unref();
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

/** RFC 6455: reason ≤ 123 байта; режем по code points, не посреди суррогата. */
function truncateCloseReason(reason: string): string {
  if (Buffer.byteLength(reason, 'utf8') <= 123) return reason;

  let result = '';

  for (const character of reason) {
    const next = result + character;
    if (Buffer.byteLength(next, 'utf8') > 123) break;
    result = next;
  }

  return result;
}

/**
 * cork/uncork — приватное поле ws (`_socket`). Feature-detect, а не расчёт
 * на внутренности: без него батчинг просто выключен, а не падает в проде
 * после обновления ws. При переходе на Rust-транспорт делается нативно.
 */
function corkOf(ws: WebSocket): CorkableSocket | null {
  const raw = (ws as unknown as { _socket?: { cork?: unknown; uncork?: unknown } })._socket;

  if (raw === undefined || typeof raw.cork !== 'function' || typeof raw.uncork !== 'function') {
    return null;
  }

  return raw as CorkableSocket;
}
