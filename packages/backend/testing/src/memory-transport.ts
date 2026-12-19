/**
 * Структурные копии WS-контракта ядра.
 *
 * @angarika/testing не должен тянуть @angarika/core в зависимости: сьюты
 * storage/rate-limit/queue автономны, а MemoryTransport проверяется против
 * App по структурной совместимости. Авторские типы остаются в core.
 */
const SEND_OK = 0;
const SEND_BACKPRESSURED = 1;
const SEND_CLOSED = 2;
type SendStatus = typeof SEND_OK | typeof SEND_BACKPRESSURED | typeof SEND_CLOSED;

interface HeadersLike {
  get(name: string): string | null;
  has(name: string): boolean;
}

interface RequestLike {
  readonly url: string;
  readonly method: string;
  readonly ip?: string;
  readonly pathname?: string;
  readonly headers: HeadersLike;
  headersEntries?(): Iterable<readonly [string, string]>;
  text(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

interface Principal {
  readonly id: string;
  readonly roles?: readonly string[];
}

interface Handshake {
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
  readonly headers: HeadersLike;
  readonly principal: Principal | null;
}

interface SocketLike {
  readonly id: string;
  readonly data: Map<string, unknown>;
  send(data: string | Uint8Array): SendStatus;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  onDrain(handler: () => void): void;
  onMessage(handler: (data: string | Uint8Array) => void): void;
  onError(handler: (error: Error) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
  onDispose(handler: () => void): void;
}

interface UpgradeAccept {
  readonly type: 'accept';
  readonly handler: (socket: SocketLike, handshake: Handshake) => void;
  readonly handshake: Handshake;
  readonly requestId: string;
  readonly subprotocol?: string;
}

interface UpgradeReject {
  readonly type: 'reject';
  readonly response: {
    readonly status: number;
    readonly statusText?: string;
    readonly headers: readonly (readonly [string, string])[];
    readonly body: unknown;
  };
}

type UpgradeDecision = UpgradeAccept | UpgradeReject;

interface UpgradeApp {
  upgrade(request: RequestLike): Promise<UpgradeDecision>;
}

function isValidCloseCode(code: number): boolean {
  if (code === 1000 || code === 1001 || code === 1011) return true;
  return Number.isInteger(code) && code >= 3000 && code <= 4999;
}

/**
 * Виртуальный сокет: без сети, с детерминированным управлением.
 *
 * Нужен для честного стресс-теста контракта: реальный сокет делает
 * backpressure и полузакрытие недетерминированными, а здесь их можно
 * вызвать вручную — и проверить логику, а не удачу.
 */
export class MemorySocket implements SocketLike {
  readonly id: string;
  readonly data = new Map<string, unknown>();

  #closed = false;
  #backpressured = false;
  #buffered = 0;

  #messageHandler: ((data: string | Uint8Array) => void) | undefined;
  #errorHandler: ((error: Error) => void) | undefined;
  #closeHandler: ((code: number, reason: string) => void) | undefined;
  #drainHandler: (() => void) | undefined;
  #disposeHandlers: (() => void)[] = [];

  readonly sent: (string | Uint8Array)[] = [];

  constructor(id: string = crypto.randomUUID()) {
    this.id = id;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get bufferedAmount(): number {
    return this.#buffered;
  }

  send(data: string | Uint8Array): SendStatus {
    if (this.#closed) return SEND_CLOSED;

    if (this.#backpressured) {
      this.#buffered += typeof data === 'string' ? data.length : data.byteLength;
      this.sent.push(data);
      return SEND_BACKPRESSURED;
    }

    this.sent.push(data);
    return SEND_OK;
  }

  close(code = 1000, reason = ''): void {
    if (!isValidCloseCode(code)) {
      throw new TypeError(`Недопустимый код закрытия: ${String(code)}`);
    }

    if (this.#closed) return;

    this.#closed = true;
    this.#dispose();
    this.#closeHandler?.(code, reason);
  }

  onDrain(handler: () => void): void {
    this.#drainHandler = handler;
  }

  /** Перезапись, а не накопление: три подписчика на onClose — почти всегда баг. */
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

  /** Множественные подписчики жизненного цикла: вызываются до onClose. */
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

  // --- Драйверы для тестов ------------------------------------------------

  /** Доставить сообщение «от клиента». После закрытия — игнорируется. */
  emitMessage(data: string | Uint8Array): void {
    if (this.#closed) return;
    this.#messageHandler?.(data);
  }

  /** Включить backpressure: следующие send() вернут SEND_BACKPRESSURED. */
  enableBackpressure(): void {
    this.#backpressured = true;
  }

  /** Буфер опустел: onDrain вызывается один раз, подписка сбрасывается. */
  drain(): void {
    this.#backpressured = false;
    this.#buffered = 0;

    const handler = this.#drainHandler;
    this.#drainHandler = undefined;
    handler?.();
  }

  /**
   * Пропажа клиента без close-фрейма: сначала ошибка, затем закрытие.
   * Порядок зафиксирован контрактом.
   */
  simulateDrop(): void {
    if (this.#closed) return;

    this.#errorHandler?.(new Error('connection lost'));
    this.#closed = true;
    this.#dispose();
    this.#closeHandler?.(1006, 'abnormal closure');
  }

  /** Клиент закрыл соединение штатно (close-фрейм дошёл). */
  remoteClose(code = 1000, reason = ''): void {
    if (this.#closed) return;

    this.#closed = true;
    // Штатное закрытие означает, что клиент уже не читает: неотправленная
    // очередь дропается без доставки. Симметрично правилу «close() ставится
    // в очередь транспорта» для нашего close().
    this.sent.length = 0;
    this.#buffered = 0;
    this.#dispose();
    this.#closeHandler?.(code, reason);
  }
}

export interface UpgradeResult {
  decision: UpgradeDecision;
  /** Создан только при accept. */
  socket?: MemorySocket;
  handshake?: Handshake;
}

/**
 * Транспорт в памяти: проходит полный путь App.upgrade() → middleware →
 * accept/reject, как это сделает реальный транспорт. Если WS поднимается
 * здесь без правок ядра — контракт апгрейда подтверждён.
 */
export class MemoryTransport {
  constructor(private readonly app: UpgradeApp) {}

  async upgrade(request: RequestLike): Promise<UpgradeResult> {
    const decision = await this.app.upgrade(request);

    if (decision.type !== 'accept') {
      return { decision };
    }

    const socket = new MemorySocket();
    decision.handler(socket, decision.handshake);

    return { decision, socket, handshake: decision.handshake };
  }
}
