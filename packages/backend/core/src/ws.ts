import type { Principal } from './auth.js';
import type { HeadersLike, RawResponse, RequestLike } from './http.js';
import type { StandardSchemaV1 } from './schema.js';

/**
 * Контракт WebSocket. Здесь только типы и чистая логика (валидация кодов
 * закрытия) — реализации транспортов появятся отдельно: MemoryTransport
 * для тестов, затем Node.
 *
 * Проект целиком: docs/ws-contract.md.
 */

// --- Backpressure -----------------------------------------------------------
// send() возвращает число, а не Promise: на сокетной нагрузке промис на
// каждое сообщение — аллокация на каждое сообщение и GC-давление.
// Вызывающий сам решает: подождать onDrain, отбросить или поставить в очередь.

export const SEND_OK = 0;
/** Данные приняты транспортом, но буфер переполнен: ждите onDrain. */
export const SEND_BACKPRESSURED = 1;
/** Сокет закрыт: не исключение и не молчаливая потеря. */
export const SEND_CLOSED = 2;

export type SendStatus = typeof SEND_OK | typeof SEND_BACKPRESSURED | typeof SEND_CLOSED;

// --- Коды закрытия ----------------------------------------------------------

/** 1000 normal, 1001 going away, 1011 internal error, 3000–4999 — приложение. */
export type CloseCode = number;

/**
 * Ядро валидирует код до передачи транспорту: опечатка пользователя не должна
 * превращаться в невалидный frame на уровне протокола.
 */
export function isValidCloseCode(code: number): boolean {
  if (code === 1000 || code === 1001 || code === 1011) return true;
  return Number.isInteger(code) && code >= 3000 && code <= 4999;
}

// --- Сокет ------------------------------------------------------------------

/**
 * Снимок HTTP-запроса на момент апгрейда. Именно снимок, а не Context:
 * HTTP-контекст живёт до конца запроса, а сокет — часами. Всё долгоживущее
 * хендлер кладёт в socket.data.
 */
export interface Handshake {
  readonly params: Record<string, string>;
  readonly query: URLSearchParams;
  readonly headers: HeadersLike;
  /**
   * Снимок principal на момент апгрейда. Живёт столько же, сколько сокет:
   * отзыв роли снимок не меняет — критичные действия перепроверяют права
   * (docs/auth.md, «Долгоживущие сокеты»).
   */
  readonly principal: Principal | null;
}

export interface SocketLike {
  readonly id: string;
  /** Долгоживущее состояние сокета. Комнаты и брокдокаст — не здесь. */
  readonly data: Map<string, unknown>;

  send(data: string | Uint8Array): SendStatus;
  close(code?: CloseCode, reason?: string): void;

  readonly bufferedAmount: number;
  /** Одноразовая подписка: буфер опустел — можно писать дальше. */
  onDrain(handler: () => void): void;

  onMessage(handler: (data: string | Uint8Array) => void): void;
  /** Транспортные ошибки живут между onMessage и onClose. */
  onError(handler: (error: Error) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
  /**
   * Множественная подписка на закрытие (hub, метрики). Не пересекается
   * с onClose («последняя регистрация выигрывает») — иначе hub сломал бы
   * пользовательский обработчик.
   */
  onDispose(handler: () => void): void;
}

/**
 * Схемы сообщений WS-канала. Ядро их не валидирует (hub гоняет строки);
 * поле существует для генераторов (клиент, документация) — «не настроил,
 * работает»: без схем подписка остаётся нетипизированной.
 */
export interface WebSocketMessageSchemas {
  /** Что сервер ожидает от клиента. */
  inbound?: StandardSchemaV1;
  /** Что сервер отдаёт клиенту. */
  outbound?: StandardSchemaV1;
}

export type SocketHandler = (socket: SocketLike, handshake: Handshake) => void;

/** Что приложение может попросить у handshake-ответа (из middleware). */
export interface WebSocketHandshakeOptions {
  subprotocol?: string;
  headers?: readonly (readonly [string, string])[];
  /**
   * Разрешённые Origin для рукопожатия. Если задан, запрос без Origin или с
   * чужим Origin получает 403 до апгрейда (CSWSH). `'*'` отключает проверку.
   * По умолчанию не задан: небраузерные клиенты (curl, боты) продолжат работать.
   */
  allowedOrigins?: readonly string[];
}

// --- Апгрейд -----------------------------------------------------------------

export interface UpgradeAccept {
  type: 'accept';
  handler: SocketHandler;
  handshake: Handshake;
  /** Тот же requestId, что ушёл бы в HTTP-ответ: нужен логам транспорта. */
  requestId: string;
  /**
   * Выбранный subprotocol. Ядро проверяет, что клиент его предлагал
   * (Sec-WebSocket-Protocol), иначе апгрейд отклоняется.
   */
  subprotocol?: string;
  /**
   * Безопасные заголовки handshake-ответа. Ядро пропускает только whitelist,
   * всё остальное молча отбрасывает: «иногда доходящие» заголовки — худший вид бага.
   */
  headers?: readonly (readonly [string, string])[];
}

/** Апгрейд отклонён (404, 401 из middleware и т.п.) — клиент получает HTTP-ответ. */
export interface UpgradeReject {
  type: 'reject';
  response: RawResponse;
}

export type UpgradeDecision = UpgradeAccept | UpgradeReject;

/**
 * Порт со стороны транспорта: ядро решает, что делать с апгрейдом,
 * транспорт выполняет handshake и отдаёт SocketLike.
 */
export interface WebSocketPort {
  upgrade(request: RequestLike, decision: UpgradeAccept): void;
}
