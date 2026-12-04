// Сгенерировано из IR Angarika. Не редактируйте вручную — регенерируйте.
import type { WsChatInbound, WsChatOutbound } from './types.js';

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onMessage(handler: (data: string | unknown) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
}

export function connectWsChat(
  url: string,
  factory: (url: string) => WebSocketLike,
  handlers: { onMessage: (message: WsChatOutbound) => void; onClose?: (code: number, reason: string) => void },
): { send: (message: WsChatInbound) => void; close: (code?: number, reason?: string) => void } {
  const socket = factory(url);
  socket.onMessage((data) => {
    handlers.onMessage((typeof data === 'string' ? JSON.parse(data) : data) as WsChatOutbound);
  });
  socket.onClose((code, reason) => { handlers.onClose?.(code, reason); });
  return {
    send(message: WsChatInbound): void {
      socket.send(typeof message === 'string' ? message : JSON.stringify(message));
    },
    close(code?: number, reason?: string): void {
      socket.close(code, reason);
    },
  };
}
