import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocketServer } from 'ws';
import type { App, RawResponse } from '@angarika/backend-core';
import type { UpgradeContext, UpgradeListener } from '@angarika/backend-node';
import { WsSocket, type WsSocketOptions } from './ws-socket.js';

export interface WebSocketOptions extends WsSocketOptions {
  /**
   * permessage-deflate отключён по умолчанию: это и скорость, и класс
   * известных атак на сжатые потоки. Включать осознанно, отдельным флагом.
   */
  perMessageDeflate?: boolean;
  /**
   * Максимальный размер входящего сообщения. 1 МиБ по умолчанию:
   * неограниченный кадр — это memory DoS на одном сокете.
   */
  maxPayload?: number;
}

/**
 * WebSocket-транспорт поверх ws.
 *
 * Апгрейд идёт через App.upgrade(): middleware, auth, выбор subprotocol —
 * всё в ядре. Здесь только handshake по RFC 6455 и SocketLike.
 */
export function upgradeWebSockets(app: App, options: WebSocketOptions = {}): UpgradeListener {
  // handleProtocols видит только request, а выбранный ядром subprotocol
  // известен на момент апгрейда — передаём его через WeakMap.
  //
  // ВНИМАНИЕ: это зона, зависящая от внутренностей ws — что handleProtocols
  // вызывается синхронно внутри handleUpgrade и что request доживает до этого
  // момента. При переходе на Rust-фреймкодек subprotocol реализуется напрямую,
  // без этого трюка. Не расширять: любые новые поля handshake — через
  // UpgradeAccept и явную запись в handshake-ответ.
  const selectedSubprotocols = new WeakMap<object, string>();

  const wss = new WebSocketServer({
    noServer: true,
    // Явно, а не по умолчанию: дефолты ws менялись между версиями, а
    // «включившееся после обновления зависимости» сжатие — тихий регресс
    // производительности и класс атак на сжатые потоки.
    perMessageDeflate: options.perMessageDeflate ?? false,
    maxPayload: options.maxPayload ?? 1024 * 1024,
    handleProtocols: (_protocols, request) => selectedSubprotocols.get(request) ?? false,
  });

  return async (context: UpgradeContext): Promise<void> => {
    const path = context.request.pathname ?? new URL(context.request.url).pathname;
    const decision = await app.upgrade(context.request);

    if (decision.type === 'reject') {
      app.logger.warn('ws.upgrade.rejected', { path, status: decision.response.status });
      writeReject(context.socket, decision.response);
      return;
    }

    app.logger.info('ws.upgrade', { path, requestId: decision.requestId });

    if (decision.subprotocol !== undefined) {
      selectedSubprotocols.set(context.incoming, decision.subprotocol);
    }

    wss.handleUpgrade(context.incoming, context.socket, context.head, (ws) => {
      // Метка на существующем TCP-соединении: WS не становится вторым in-flight.
      context.setState('ws');

      const socket = new WsSocket(ws, { ...options, logger: app.logger });

      try {
        decision.handler(socket, decision.handshake);
      } catch (error) {
        // Ошибка в синхронной части WS-хендлера не должна ронять процесс:
        // закрываем только этот сокет.
        app.logger.error('ws.handler.error', {
          path,
          error: error instanceof Error ? error.message : String(error),
        });
        socket.close(1011, 'internal error');
      }
    });
  };
}

/** Отклонённый апгрейд — обычный HTTP-ответ, после которого сокет закрывается. */
function writeReject(socket: Socket, response: RawResponse): void {
  const body = typeof response.body === 'string' ? response.body : '';

  // Content-Length ставим только если ядро его не поставило: дубль заголовка
  // ломает часть прокси и клиентов, а RawResponse этого не запрещает.
  const hasContentLength = response.headers.some(([key]) => key.toLowerCase() === 'content-length');

  const lines = [`HTTP/1.1 ${String(response.status)} ${STATUS_CODES[response.status] ?? ''}`];

  for (const [key, value] of response.headers) {
    lines.push(`${key}: ${value}`);
  }

  if (!hasContentLength) {
    lines.push(`content-length: ${String(Buffer.byteLength(body))}`);
  }

  lines.push('connection: close', '', body);

  socket.end(lines.join('\r\n'));
}

export { WsSocket, type WsSocketOptions } from './ws-socket.js';
