/**
 * Fixture: форма, которую реально отдаёт `@angarika/client-generator` (`ws.ts`).
 *
 * Намеренно копирует сгенерированный контракт (интерфейсы и connect<Name>),
 * чтобы адаптер тестировался против фактического WS-клиента, а не против
 * удобной заглушки. Runtime-часть повторяет поведение генератора: JSON
 * сообщений парсится в `onMessage`, `send` сериализует объект.
 * Генератор пишет `data: string | unknown`; здесь `unknown` — тот же тип, но
 * без lint-дубля `unknown` в union.
 */

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onMessage(handler: (data: unknown) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
}

export interface ChatInbound {
  readonly text: string;
}

export interface ChatOutbound {
  readonly from?: string;
  readonly text: string;
}

export function connectWsChat(
  url: string,
  factory: (url: string) => WebSocketLike,
  handlers: {
    onMessage: (message: ChatOutbound) => void;
    onClose?: (code: number, reason: string) => void;
  },
): { send: (message: ChatInbound) => void; close: (code?: number, reason?: string) => void } {
  const socket = factory(url);
  socket.onMessage((data) => {
    handlers.onMessage((typeof data === 'string' ? JSON.parse(data) : data) as ChatOutbound);
  });
  socket.onClose((code, reason) => {
    handlers.onClose?.(code, reason);
  });

  return {
    send(message: ChatInbound): void {
      socket.send(typeof message === 'string' ? message : JSON.stringify(message));
    },
    close(code?: number, reason?: string): void {
      socket.close(code, reason);
    },
  };
}

/** Тестовый сокет: запоминает отправленное и позволяет эмулировать события. */
export class FakeSocket implements WebSocketLike {
  static readonly instances: FakeSocket[] = [];

  static reset(): void {
    FakeSocket.instances.length = 0;
  }

  readonly url: string;
  readonly sent: string[] = [];
  closed = false;
  closeCode: number | undefined;
  closeReason: string | undefined;

  readonly #messageHandlers: ((data: unknown) => void)[] = [];
  readonly #closeHandlers: ((code: number, reason: string) => void)[] = [];

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }

  onMessage(handler: (data: unknown) => void): void {
    this.#messageHandlers.push(handler);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    this.#closeHandlers.push(handler);
  }

  /** Эмуляция серверного сообщения: генератор парсит JSON сам. */
  emit(message: ChatOutbound): void {
    for (const handler of this.#messageHandlers) handler(JSON.stringify(message));
  }

  /** Эмуляция закрытия сокета сервером/сетью. */
  emitClose(code = 1000, reason = 'bye'): void {
    for (const handler of this.#closeHandlers) handler(code, reason);
  }
}
