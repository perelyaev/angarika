import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocketServer, type WebSocket as WsConnection } from 'ws';
import type { App, RawBody, RawResponse } from '@angarika/core';
import type { UpgradeContext, UpgradeListener } from '@angarika/node';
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
  /**
   * Период ping/pong-heartbeat в миллисекундах (0 — выключить).
   * Полумёртвые TCP (мобильные сети, NAT) без него висят часами.
   */
  heartbeatMs?: number;
}

/**
 * Runtime-опции транспорта: раскладываются в опции `serve()`.
 * Для Node это `{ upgrade }` — обработчик `upgrade`-события node:http.
 */
export interface WebSocketRuntimeOptions {
  upgrade: UpgradeListener;
}

/**
 * WebSocket-транспорт поверх ws.
 *
 * Апгрейд идёт через App.upgrade(): middleware, auth, выбор subprotocol —
 * всё в ядре. Здесь только handshake по RFC 6455 и SocketLike.
 *
 * Возвращает runtime-опции для `serve()`: `serve(app, { port, ...websocket(app) })`.
 */
export function websocket(app: App, options: WebSocketOptions = {}): WebSocketRuntimeOptions {
  return { upgrade: createUpgradeListener(app, options) };
}

/**
 * @deprecated Переименовано в `websocket()`; алиас сохранён для обратной
 * совместимости и будет удалён в следующем мажорном релизе. Учтите, что
 * deprecated-алиас возвращает те же runtime-опции `{ upgrade }`, а не листенер:
 * `serve(app, { ...upgradeWebSockets(app) })`.
 */
export const upgradeWebSockets: typeof websocket = websocket;

function createUpgradeListener(app: App, options: WebSocketOptions): UpgradeListener {
  // handleProtocols видит только request, а выбранный ядром subprotocol
  // известен на момент апгрейда — передаём его через WeakMap.
  //
  // ВНИМАНИЕ: это зона, зависящая от внутренностей ws — что handleProtocols
  // вызывается синхронно внутри handleUpgrade и что request доживает до этого
  // момента. При переходе на Rust-фреймкодек subprotocol реализуется напрямую,
  // без этого трюка. Не расширять: любые новые поля handshake — через
  // UpgradeAccept и явную запись в handshake-ответ.
  const selectedSubprotocols = new WeakMap<object, string>();

  const heartbeatMs = options.heartbeatMs ?? 30_000;

  if (!Number.isInteger(heartbeatMs) || heartbeatMs < 0) {
    throw new RangeError('WebSocket: heartbeatMs должен быть неотрицательным целым');
  }

  const wss = new WebSocketServer({
    noServer: true,
    // Явно, а не по умолчанию: дефолты ws менялись между версиями, а
    // «включившееся после обновления зависимости» сжатие — тихий регресс
    // производительности и класс атак на сжатые потоки.
    perMessageDeflate: options.perMessageDeflate ?? false,
    maxPayload: options.maxPayload ?? 1024 * 1024,
    // false — «не выбирать протокол»: ws ответит 101 без Sec-WebSocket-Protocol.
    // Сервер выбор приложения не подменяет; клиент, предлагавший протоколы,
    // такой ответ по RFC 6455 отклоняет — поэтому недостающий выбор пишем в лог.
    handleProtocols: (protocols, request) => {
      const selected = selectedSubprotocols.get(request);

      if (selected !== undefined) return selected;

      if (protocols.size > 0) {
        app.logger.warn('ws.subprotocol.none_selected', { offered: [...protocols].join(',') });
      }

      return false;
    },
  });

  // Живые сокеты: pong вернул — считаем живым. Set, а не поле на ws, чтобы
  // не трогать объект библиотеки.
  const alive = new Set<WsConnection>();

  if (heartbeatMs > 0) {
    const timer = setInterval(() => {
      for (const ws of wss.clients) {
        if (!alive.has(ws)) {
          // Pong не пришёл за период: соединение мертво, освобождаем fd.
          ws.terminate();
          continue;
        }

        alive.delete(ws);
        ws.ping();
      }
    }, heartbeatMs);

    // Heartbeat не должен держать процесс живым при shutdown.
    timer.unref();
    wss.on('close', () => {
      clearInterval(timer);
    });
  }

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
    } else if (context.incoming.headers['sec-websocket-protocol'] !== undefined) {
      // Клиент предложил протоколы, приложение не выбрало: 101 без заголовка.
      // Клиент по RFC 6455 обязан отклонить такое соединение; сервер не
      // подменяет выбор приложения. Диагностируем, чтобы это не было тишиной.
      app.logger.warn('ws.subprotocol.none_selected', { path });
    }

    const handler = decision.handler;
    const handshake = decision.handshake;

    wss.handleUpgrade(context.incoming, context.socket, context.head, (ws) => {
      // Метка на существующем TCP-соединении: WS не становится вторым in-flight.
      context.setState('ws');

      if (heartbeatMs > 0) {
        alive.add(ws);
        ws.on('pong', () => {
          alive.add(ws);
        });
        ws.on('close', () => {
          alive.delete(ws);
        });
      }

      const socket = new WsSocket(ws, { ...options, logger: app.logger });

      try {
        // Тип SocketHandler — void; async-функция кладёт сюда Promise.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        const invoke = handler as (...args: Parameters<typeof handler>) => unknown;
        const result = invoke(socket, handshake);
        if (result instanceof Promise) {
          // Async-хендлер допустим, но его промис не должен уходить
          // в unhandled rejection: закрываем только этот сокет.
          result.catch((error: unknown) => {
            app.logger.error('ws.handler.async_error', {
              path,
              error: error instanceof Error ? error.message : String(error),
            });
            socket.close(1011, 'internal error');
          });
        }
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
  const body = bodyToString(response.body);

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

/**
 * Тело reject-ответа в строку: ядро разрешает Uint8Array, а раньше байты
 * молча превращались в пустое тело при неверном content-length.
 * Потоки в reject не приходят — контракт отклонения синхронный.
 */
function bodyToString(body: RawBody): string {
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  return '';
}

export { WsSocket, type WsSocketOptions } from './ws-socket.js';
