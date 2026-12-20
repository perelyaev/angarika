/**
 * Структурные типы и константы, которыми пользуется автономный hub-root.
 *
 * Публичные контракты сокета и логгера принадлежат @angarika/core; hub
 * реализует работу с ними структурно и проверяет совместимость type-level
 * тестом. Core нужен только необязательному подпути ./feature.
 */
export type SendStatus = 0 | 1 | 2;

export const SEND_OK = 0;
export const SEND_BACKPRESSURED = 1;
export const SEND_CLOSED = 2;

export interface SocketLike {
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

export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface LoggerPort {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

export const nullLogger: LoggerPort = Object.freeze({
  debug(): void {
    // Hub без логгера молчит по умолчанию.
  },
  info(): void {
    // Hub без логгера молчит по умолчанию.
  },
  warn(): void {
    // Hub без логгера молчит по умолчанию.
  },
  error(): void {
    // Hub без логгера молчит по умолчанию.
  },
});
