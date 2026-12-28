import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { BlockList, isIP } from 'node:net';
import type { Socket } from 'node:net';
import {
  createRequestId,
  defaultMessages,
  HttpError,
  nullLogger,
  toRawErrorResponse,
  type App,
  type HeadersLike,
  type LoggerPort,
  type RawBody,
  type RequestLike,
} from '@angarika/core';
import { stdoutLogger } from './logger.js';

export { nodeCrypto, type CryptoPort } from './crypto.js';
export {
  stderrLogger,
  stdoutLogger,
  type JsonLoggerOptions,
  type StderrLoggerOptions,
  type StdoutLoggerOptions,
} from './logger.js';
export { startMetricsServer, type MetricsServer } from './metrics.js';
export { serveStatic, type ServeStaticOptions } from './static.js';
export { resolvePath, type ResolveResult } from './resolve.js';

export type ShutdownResult = 'drained' | 'timeout';

export interface ShutdownOptions {
  /** Прерывает ожидание и закрывает всё жёстко — на случай SIGKILL-дедлайна. */
  signal?: AbortSignal;
}

/**
 * Состояние сокета описывает, что он делает с сетью, а не что происходит
 * в приложении. Переходы линейные: idle → reading → writing → idle,
 * плюс две ветки в streaming/ws, откуда один выход — закрытие.
 *
 * streaming — не отдельная точка входа, а ветка внутри writing: пока тело
 * не начали писать, ответ не отличим от обычного. Практически это одно
 * присваивание в момент, когда тело оказалось AsyncIterable.
 */
export type SocketState = 'idle' | 'reading' | 'writing' | 'streaming' | 'ws';

export interface ListenStats {
  connections: number;
  inFlight: number;
  states: Record<SocketState, number>;
}

export interface ListenHandle {
  readonly server: Server;
  /** Фактический порт: при port: 0 подставляет выданный ОС. */
  readonly port: number;
  /** Резолвится, когда сервер реально слушает (или reject при ошибке). */
  ready(): Promise<void>; /**
   * Graceful shutdown: перестать принимать, закрыть idle, довести in-flight,
   * по таймауту — прибить всё. Идемпотентен: повторный вызов вернёт тот же промис.
   */
  shutdown(options?: ShutdownOptions): Promise<ShutdownResult>;
  stats(): ListenStats;
}

export interface HealthOptions {
  /** Путь liveness; по умолчанию /livez. */
  live?: string;
  /** Путь readiness; по умолчанию /readyz. */
  ready?: string;
  /** false → 503; async разрешён (проверка адаптеров). */
  readyCheck?: () => boolean | Promise<boolean>;
}

export interface ListenOptions {
  port?: number;
  host?: string;
  /**
   * Богатый Request вместо FastRequest.
   * true — clone/json/formData/signal/поток тела;
   * false (дефолт) — только method/url/pathname/headers/text().
   */
  richRequest?: boolean;
  /** Сколько ждать in-flight при shutdown. По умолчанию 10 секунд. */
  shutdownTimeout?: number;
  /**
   * keep-alive соединения. По умолчанию 5 с (как в Node). За прокси с
   * таймаутом 60 с+ поднимите до 65 с, иначе прокси увидит обрыв раньше.
   */
  keepAliveTimeout?: number;
  /** Тайм-аут заголовков. По умолчанию 60 с и обязан быть больше keepAlive. */
  headersTimeout?: number;
  /** Тайм-аут всего запроса. По умолчанию 300 с; 0 — отключить. */
  requestTimeout?: number;
  /**
   * IP или CIDR reverse-proxy, которым доверяем X-Forwarded-For.
   * Пусто (по умолчанию) — заголовок игнорируется. Поддерживаются IPv4/IPv6
   * и подсети (`10.0.0.0/8`, `::1/128`).
   */
  trustedProxies?: readonly string[];
  /**
   * Логгер запросов. По умолчанию `serve()` включает `stdoutLogger()`, если
   * приложение не создано с явным `logger`; `false` полностью отключает логи
   * (ставит `nullLogger`). Логгер общий для приложения и всех его серверов.
   */
  logger?: LoggerPort | false;
  /** Базовые security-заголовки; по умолчанию включены. */
  securityHeaders?: boolean;
  /**
   * Публичный origin приложения для абсолютных ссылок и редиректов
   * (`https://api.example.com`). Путь/query/креды запрещены. По умолчанию
   * `http://localhost`: Host клиента в URL не попадает и остаётся недоверенным.
   */
  publicOrigin?: string;
  /** Лимит заголовков запроса; по умолчанию 16 КиБ (Node). */
  maxHeaderBytes?: number;
  /**
   * Liveness/readiness вне пользовательского роутинга: пути не попадают в IR,
   * OpenAPI и клиент. По умолчанию выключено.
   */
  health?: HealthOptions;
  /**
   * Максимальный размер тела запроса в байтах. По умолчанию 1 МиБ: без
   * лимита один POST кладёт память. Превышение — 413, тело не буферизуется.
   */
  maxBodyBytes?: number;
  /**
   * Обработчик WebSocket-апгрейдов. Сюда передаётся `upgrade` из
   * runtime-опций `websocket(app)` (@angarika/websocket): `serve(app, { ...websocket(app) })`.
   * Без него апгрейды не обслуживаются, а наличие WS-роутов в приложении —
   * ошибка старта.
   */
  upgrade?: UpgradeListener;
  onReady?: (server: Server) => void;
}

/** Контекст апгрейда для WS-транспорта: сырые node-объекты, не типы ядра. */
export interface UpgradeContext {
  readonly request: RequestLike;
  readonly incoming: IncomingMessage;
  readonly socket: Socket;
  readonly head: Buffer;
  /**
   * Пометить TCP-соединение как WS. Именно метка на существующем соединении,
   * а не запись нового: WS-сокет на том же TCP не должен выглядеть вторым in-flight.
   */
  setState(state: SocketState): void;
}

export type UpgradeListener = (context: UpgradeContext) => Promise<void> | void;

/**
 * Собираем тело запроса целиком.
 *
 * Fetch API требует уже готовый BodyInit, а потоковый мост node:http →
 * ReadableStream добавим отдельно, когда появится загрузка файлов.
 * Лимит проверяется до накопления: превышение не оставляет тело в памяти.
 */
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/**
 * База для `request.url`. Хост ядру не нужен: pathname берётся из сырого
 * `incoming.url`, а абсолютный URL в контракте не участвует. Собирать URL из
 * заголовка Host нельзя — `Host: a/secret` подмешивается в путь и меняет
 * маршрут в rich-режиме. Реальный хост отдаём отдельно, как `ctx.host`.
 */
const REQUEST_ORIGIN = 'http://localhost';

type BodyResult = { ok: true; body: Buffer | null } | { ok: false; tooLarge: true };

function readBody(request: IncomingMessage, maxBytes: number): Promise<BodyResult> {
  return new Promise((resolve, reject) => {
    const declared = request.headers['content-length'];
    const declaredLength = typeof declared === 'string' ? Number(declared) : NaN;

    // Content-Length позволяет отказаться ещё до чтения тела.
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      request.resume();
      resolve({ ok: false, tooLarge: true });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let finished = false;

    const cleanup = (): void => {
      request.off('data', onData);
      request.off('end', onEnd);
      request.off('error', onError);
    };

    const onData = (chunk: Buffer): void => {
      total += chunk.length;

      if (total > maxBytes) {
        finished = true;
        cleanup();
        // Дальше не копим: остаток отбрасываем, сокет закроет обработчик.
        request.resume();
        resolve({ ok: false, tooLarge: true });
        return;
      }

      chunks.push(chunk);
    };

    const onEnd = (): void => {
      if (finished) return;
      finished = true;
      cleanup();
      // Один чанк — обычный случай для JSON: не копируем через concat.
      resolve({
        ok: true,
        body: chunks.length === 1 ? (chunks[0] ?? Buffer.alloc(0)) : Buffer.concat(chunks),
      });
    };

    const onError = (error: Error): void => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(error);
    };

    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
  });
}

/** 413 пишется транспортом: app.handle сюда не доходит, тело не читается. */
function writePayloadTooLarge(outgoing: ServerResponse, incoming: IncomingMessage): void {
  const requestId = createRequestId();
  const raw = toRawErrorResponse(
    new HttpError(413, defaultMessages.payload_too_large, { code: 'payload_too_large' }),
    requestId,
    defaultMessages,
  );

  outgoing.statusCode = raw.status;

  for (const [key, value] of raw.headers) outgoing.setHeader(key, value);

  outgoing.setHeader('x-request-id', requestId);
  outgoing.setHeader('connection', 'close');
  outgoing.end(typeof raw.body === 'string' ? raw.body : undefined, () => {
    incoming.destroy();
  });
}

function toHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, raw] of Object.entries(request.headers)) {
    if (raw === undefined) continue;
    headers.set(key, Array.isArray(raw) ? raw.join(', ') : raw);
  }
  return headers;
}

async function handleRequest(
  app: App,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  isShuttingDown: () => boolean,
  onState: (state: SocketState) => void,
  maxBodyBytes: number,
  ip: string,
  securityHeaders: boolean,
  health: HealthOptions | undefined,
  origin: string,
  shutdownSignal?: AbortSignal,
): Promise<void> {
  const method = incoming.method ?? 'GET';

  const hostResult = parseHostHeader(incoming.headers.host);
  if (!hostResult.ok) {
    writeBadRequest(outgoing, incoming);
    return;
  }

  const target = canonicalTarget(incoming.url ?? '/', origin);
  if (target === null) {
    writeBadRequest(outgoing, incoming);
    return;
  }

  const healthResult = await answerHealth(incoming, method, health);
  if (healthResult !== null) {
    writeHealth(outgoing, healthResult);
    return;
  }
  // У GET/HEAD тела не бывает, а подписка на 'data'/'end' — это лишний тик
  // event loop на каждый запрос. На бенчмарке это стоило ~половины скорости.
  const mayHaveBody = method !== 'GET' && method !== 'HEAD';
  const bodyResult = mayHaveBody
    ? await readBody(incoming, maxBodyBytes)
    : ({ ok: true, body: null } as const);

  if (!bodyResult.ok) {
    writePayloadTooLarge(outgoing, incoming);
    return;
  }

  const body = bodyResult.body;

  let request: Request;

  try {
    request = new Request(target.url, {
      method,
      headers: toHeaders(incoming),
      ...(body !== null && body.length > 0 ? { body } : {}),
      duplex: 'half',
      ...(shutdownSignal === undefined ? {} : { signal: shutdownSignal }),
    });
  } catch {
    writeBadRequest(outgoing, incoming);
    return;
  }
  // Request — платформенный объект; ip кладём own-свойством, чтобы ядро
  // видело клиента без отдельного порта.
  Object.defineProperty(request, 'ip', { value: ip, enumerable: false });
  Object.defineProperty(request, 'host', {
    value: hostResult.host,
    enumerable: false,
  });

  const response = await app.fetch(request);
  const skipBody = method === 'HEAD' || response.body === null;

  // Парсинг закончен, начинаем писать ответ.
  onState('writing');

  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => outgoing.setHeader(key, value));
  if (securityHeaders) applySecurityHeaders(outgoing);

  // Во время остановки просим клиента не переиспользовать соединение.
  if (isShuttingDown()) outgoing.setHeader('connection', 'close');

  if (skipBody) {
    outgoing.end();
    return;
  }

  // Если размер известен (ctx.json/ctx.text выставляют его), забираем тело
  // одним куском — это быстрее потока. Иначе пишем потоком, не буферизуя.
  if (response.headers.has('content-length')) {
    outgoing.end(Buffer.from(await response.arrayBuffer()));
    return;
  }

  onState('streaming');

  try {
    // pipeline, а не ручной цикл: при обрыве клиента он уничтожает источник,
    // и тело Response отменяется — для статики это возврат file descriptor.
    // Ручной for await оставлял поток неотменённым (регрессия fast-пути).
    await pipeline(Readable.fromWeb(response.body), outgoing);
  } catch {
    outgoing.destroy();
  }
}

/**
 * Лёгкий request для быстрого режима: только то, что реально использует ядро.
 *
 * Класс, а не литерал с замыканиями: методы живут на прототипе, заголовки
 * создаются лениво. На GET они обычно не нужны вовсе — лишние объекты на
 * каждый запрос заметны, когда ядро стоит 4 мкс, а весь запрос — 90.
 */
class FastRequest implements RequestLike {
  readonly url: string;
  readonly method: string;
  readonly ip: string;
  readonly host: string | null;
  readonly pathname: string;
  readonly signal?: AbortSignal;

  readonly #rawHeaders: IncomingHttpHeaders;
  readonly #body: Buffer | null;
  #headers: HeadersLike | undefined;

  constructor(
    incoming: IncomingMessage,
    body: Buffer | null,
    ip: string,
    host: string | null,
    url: string,
    pathname: string,
    signal?: AbortSignal,
  ) {
    this.#rawHeaders = incoming.headers;
    this.#body = body;
    this.ip = ip;
    this.host = host;
    this.url = url;
    // Путь уже канонизирован тем же URL-парсером, что и в rich-режиме:
    // dot-сегменты и закодированные формы не расходятся между режимами.
    this.pathname = pathname;
    if (signal !== undefined) this.signal = signal;
    this.method = incoming.method ?? 'GET';
  }

  get headers(): HeadersLike {
    return (this.#headers ??= {
      get: (name: string): string | null => {
        const value = this.#rawHeaders[name.toLowerCase()];
        if (value === undefined) return null;
        return Array.isArray(value) ? value.join(', ') : value;
      },
      has: (name: string): boolean => this.#rawHeaders[name.toLowerCase()] !== undefined,
    });
  }

  headersEntries(): Iterable<[string, string]> {
    const entries: [string, string][] = [];

    for (const [key, value] of Object.entries(this.#rawHeaders)) {
      if (value === undefined) continue;
      entries.push([key, Array.isArray(value) ? value.join(', ') : value]);
    }

    return entries;
  }

  text(): Promise<string> {
    return Promise.resolve(this.#body?.toString('utf8') ?? '');
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    if (this.#body === null) return Promise.resolve(new ArrayBuffer(0));
    const copy = new Uint8Array(this.#body);
    return Promise.resolve(copy.buffer);
  }
}

async function handleRequestFast(
  app: App,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  isShuttingDown: () => boolean,
  onState: (state: SocketState) => void,
  maxBodyBytes: number,
  ip: string,
  securityHeaders: boolean,
  health: HealthOptions | undefined,
  origin: string,
  shutdownSignal?: AbortSignal,
): Promise<void> {
  const method = incoming.method ?? 'GET';

  const hostResult = parseHostHeader(incoming.headers.host);
  if (!hostResult.ok) {
    writeBadRequest(outgoing, incoming);
    return;
  }

  const target = canonicalTarget(incoming.url ?? '/', origin);
  if (target === null) {
    writeBadRequest(outgoing, incoming);
    return;
  }

  const healthResult = await answerHealth(incoming, method, health);
  if (healthResult !== null) {
    writeHealth(outgoing, healthResult);
    return;
  }
  const mayHaveBody = method !== 'GET' && method !== 'HEAD';
  const bodyResult = mayHaveBody
    ? await readBody(incoming, maxBodyBytes)
    : ({ ok: true, body: null } as const);

  if (!bodyResult.ok) {
    writePayloadTooLarge(outgoing, incoming);
    return;
  }

  const raw = await app.handle(
    new FastRequest(
      incoming,
      bodyResult.body,
      ip,
      hostResult.host,
      target.url,
      target.pathname,
      shutdownSignal,
    ),
  );

  // Парсинг закончен, начинаем писать ответ.
  onState('writing');

  // Заголовки собираем в объект и отдаём одним writeHead: меньше вызовов,
  // и Node сам решает, как их сериализовать.
  const headers = collectHeaders(raw.headers);

  // Во время остановки просим клиента не переиспользовать соединение.
  if (isShuttingDown()) headers.connection = 'close';

  // Для HEAD заголовки как у GET (включая Content-Length), но тело не отправляем.
  const hasResponseBody = raw.body !== null;
  const skipBody = method === 'HEAD' || !hasResponseBody;

  if (securityHeaders) {
    headers['x-content-type-options'] ??= 'nosniff';
    headers['referrer-policy'] ??= 'strict-origin-when-cross-origin';
    headers['x-frame-options'] ??= 'DENY';
  }

  // Явный Content-Length избавляет от chunked: если размер известен, сообщаем его.
  // Для HEAD он тоже нужен — по стандарту заголовки должны совпадать с GET.
  if (hasResponseBody && hasBody(raw.status) && headers['content-length'] === undefined) {
    const length = knownLength(raw.body);
    if (length !== null) headers['content-length'] = String(length);
  }

  outgoing.writeHead(raw.status, headers);

  if (skipBody) {
    outgoing.end();
    return;
  }

  await writeBody(outgoing, raw.body, onState);
}

function collectHeaders(
  pairs: readonly (readonly [string, string])[],
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};

  for (const [key, value] of pairs) {
    const existing = headers[key];
    if (existing === undefined) headers[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else headers[key] = [existing, value];
  }

  return headers;
}

function knownLength(body: RawBody): number | null {
  if (typeof body === 'string') return Buffer.byteLength(body);
  if (body instanceof Uint8Array) return body.byteLength;
  return null;
}

/** Пишет тело в сокет: строку/байты одним куском, поток — чанками с backpressure. */
async function writeBody(
  outgoing: ServerResponse,
  body: RawBody,
  onState: (state: SocketState) => void,
): Promise<void> {
  if (body === null) {
    outgoing.end();
    return;
  }

  if (typeof body === 'string' || body instanceof Uint8Array) {
    outgoing.end(body);
    return;
  }

  // Поток: не собираем ответ в памяти. pipeline уничтожает источник при
  // закрытии/ошибке назначения — это и есть возврат fd статики.
  onState('streaming');

  try {
    await pipeline(Readable.from(body), outgoing);
  } catch {
    outgoing.destroy();
  }
}

/** У 204 и 304 тела нет — Content-Length для них не ставим. */
function hasBody(status: number): boolean {
  return status !== 204 && status !== 304;
}

interface ConnectionState {
  state: SocketState;
}

/**
 * IPv4-mapped IPv6 → dotted IPv4. Поддерживает dotted и hex-формы,
 * регистр не важен; всё остальное (включая невалидный `::ffff:...`) не трогаем.
 */
function canonicalizeIpv6(ip: string): string {
  const value = ip.trim();
  if (isIP(value) !== 6) return value;
  try {
    return new URL(`http://[${value}]/`).hostname.slice(1, -1);
  } catch {
    return value;
  }
}

function isMappedIpv6(ip: string): boolean {
  if (isIP(ip) !== 6) return false;
  return /^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/iu.test(canonicalizeIpv6(ip));
}

function mappedIpv4(ip: string): string | null {
  const value = canonicalizeIpv6(ip);
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(value);
  if (dotted !== null) {
    const candidate = dotted[1];
    return candidate !== undefined && isIP(candidate) === 4 ? candidate : null;
  }

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(value);
  if (hex === null) return null;
  const high = Number.parseInt(hex[1] ?? '0', 16);
  const low = Number.parseInt(hex[2] ?? '0', 16);
  return `${String(high >> 8)}.${String(high & 0xff)}.${String(low >> 8)}.${String(low & 0xff)}`;
}

function normalizeIp(ip: string): string {
  return mappedIpv4(ip) ?? ip.trim();
}

type HostResult = { ok: true; host: string | null } | { ok: false };

/**
 * Строгий разбор Host. Хост не влияет на путь (URL собирается от
 * константного origin), но синтаксически невалидный Host — это 400, а не
 * молчаливый `null`: иначе клиент управляет долей 5xx в метриках.
 */
function parseHostHeader(value: string | string[] | undefined): HostResult {
  if (value === undefined) return { ok: true, host: null };
  if (typeof value !== 'string') return { ok: false };

  const raw = value.trim().toLowerCase();
  if (raw === '' || raw.length > 260) return { ok: false };
  if (raw.includes('@') || /[\s/\\?#]/u.test(raw)) return { ok: false };

  let portPart: string | undefined;

  if (raw.startsWith('[')) {
    const bracketed = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/u.exec(raw);
    if (bracketed === null) return { ok: false };
    const inner = bracketed[1];
    if (inner === undefined || isIP(inner) !== 6) return { ok: false };
    portPart = bracketed[2];
  } else {
    let hostPart: string;
    const colon = raw.lastIndexOf(':');
    if (colon === -1) {
      hostPart = raw;
    } else {
      // Второе двоеточие без скобок — IPv6 в недопустимой форме.
      if (raw.indexOf(':') !== colon) return { ok: false };
      hostPart = raw.slice(0, colon);
      portPart = raw.slice(colon + 1);
      if (hostPart === '') return { ok: false };
    }

    if (hostPart.length > 253) return { ok: false };

    if (isIP(hostPart) === 0) {
      const labels = hostPart.split('.');
      const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
      if (!labels.every((label) => validLabel.test(label))) return { ok: false };
    }
  }

  if (portPart !== undefined) {
    if (!/^\d{1,5}$/u.test(portPart)) return { ok: false };
    const port = Number(portPart);
    if (port < 1 || port > 65535) return { ok: false };
  }

  return { ok: true, host: raw };
}

interface RequestTarget {
  url: string;
  pathname: string;
}

/**
 * Одна канонизация request-target для обоих режимов: dot-сегменты,
 * закодированные `.`/`..` и повторные слэши обрабатывает URL-парсер, а не
 * самодельный split. Некорректный target — 400.
 */
function canonicalTarget(rawUrl: string, origin: string): RequestTarget | null {
  if (rawUrl === '' || rawUrl === '*') return null;

  const absolute = /^[a-z][a-z0-9+.-]*:\/\//iu.test(rawUrl);
  let url: URL;

  try {
    url = new URL(absolute ? rawUrl : `${origin}${rawUrl}`);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;

  return {
    url: `${origin}${url.pathname}${url.search}`,
    pathname: url.pathname,
  };
}

/** Публичный origin — конфиг, а не Host: только схема http(s) и authority. */
function parsePublicOrigin(value: string): string {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new TypeError(
      `serve: publicOrigin должен быть абсолютным http(s) URL, получено «${value}»`,
    );
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`serve: publicOrigin поддерживает только http(s), получено «${value}»`);
  }

  if (
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError(
      `serve: publicOrigin — только origin без пути, query и кредов, получено «${value}»`,
    );
  }

  return url.origin;
}

/** 400 до чтения тела: невалидный Host/target не должен доходить до app. */
function writeBadRequest(outgoing: ServerResponse, incoming: IncomingMessage): void {
  const requestId = createRequestId();
  const raw = toRawErrorResponse(
    new HttpError(400, 'Некорректный HTTP-запрос', { code: 'bad_request' }),
    requestId,
    defaultMessages,
  );

  outgoing.statusCode = raw.status;
  for (const [key, value] of raw.headers) outgoing.setHeader(key, value);
  outgoing.setHeader('x-request-id', requestId);
  outgoing.setHeader('connection', 'close');
  outgoing.end(typeof raw.body === 'string' ? raw.body : undefined, () => {
    incoming.destroy();
  });
}

/** Адрес из X-Forwarded-For: только валидный IP, опционально с портом. */
function parseForwardedIp(raw: string): string | null {
  const value = raw.trim();
  if (value === '' || value.length > 64) return null;

  const direct = isIP(value);
  if (direct !== 0) return normalizeIp(value);

  if (value.startsWith('[')) {
    const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/u.exec(value);
    const inner = bracketed?.[1];
    return inner !== undefined && isIP(inner) === 6 ? normalizeIp(inner) : null;
  }

  const ipv4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/u.exec(value);
  const host = ipv4Port?.[1];
  return host !== undefined && isIP(host) === 4 ? normalizeIp(host) : null;
}

interface TrustedProxies {
  readonly ipv4: BlockList;
  readonly ipv6: BlockList;
}

function createTrustedProxies(values: readonly string[]): TrustedProxies {
  // Раздельные списки: Node BlockList.check(ipv4) может считать IPv4
  // входящим в IPv6-подсеть через ::ffff:0:0/96.
  const trusted: TrustedProxies = { ipv4: new BlockList(), ipv6: new BlockList() };

  for (const value of values) {
    const slash = value.indexOf('/');
    const rawAddress = (slash === -1 ? value : value.slice(0, slash)).trim();
    const ip = normalizeIp(rawAddress);
    const family = isIP(ip);
    if (family === 0) {
      throw new TypeError(`serve: trustedProxies ожидает IP или CIDR, получено «${value}»`);
    }

    if (slash === -1) {
      if (family === 4) trusted.ipv4.addAddress(ip, 'ipv4');
      else trusted.ipv6.addAddress(ip, 'ipv6');
      continue;
    }

    const prefixText = value.slice(slash + 1);
    if (!/^\d{1,3}$/u.test(prefixText)) {
      throw new TypeError(`serve: trustedProxies: неверный CIDR «${value}»`);
    }
    let prefix = Number(prefixText);
    const maximum = family === 4 ? 32 : 128;

    // Mapped CIDR ::ffff:a.b.c.d/104 эквивалентен IPv4 /8.
    if (family === 4 && prefix > maximum) {
      if (!isMappedIpv6(rawAddress) || prefix < 96) {
        throw new TypeError(
          `serve: trustedProxies: префикс вне 0..${String(maximum)} в «${value}»`,
        );
      }
      prefix -= 96;
    }
    if (prefix < 0 || prefix > maximum) {
      throw new TypeError(`serve: trustedProxies: префикс вне 0..${String(maximum)} в «${value}»`);
    }

    if (family === 4) trusted.ipv4.addSubnet(ip, prefix, 'ipv4');
    else trusted.ipv6.addSubnet(ip, prefix, 'ipv6');
  }

  return trusted;
}

function isTrustedProxy(trusted: TrustedProxies, ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return trusted.ipv4.check(ip, 'ipv4');
  if (family === 6) return trusted.ipv6.check(ip, 'ipv6');
  return false;
}

function resolveClientIp(incoming: IncomingMessage, trusted: TrustedProxies): string {
  const peer = normalizeIp(incoming.socket.remoteAddress ?? '');

  if (!isTrustedProxy(trusted, peer)) return peer;

  const raw = incoming.headers['x-forwarded-for'];
  if (raw === undefined) return peer;

  // Прод-форма: HAProxy/nginx кладут ровно один адрес. Не аллоцируем
  // массивы/замыкания ради цепочки, которой нет.
  if (typeof raw === 'string' && !raw.includes(',')) {
    return parseForwardedIp(raw) ?? peer;
  }

  const chain = (Array.isArray(raw) ? raw.join(',') : raw)
    .split(',')
    .map((item) => parseForwardedIp(item))
    .filter((item): item is string => item !== null);

  chain.push(peer);

  // Справа налево: первый адрес, которому не доверяем, — клиент.
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const candidate = chain[index];
    if (candidate !== undefined && !isTrustedProxy(trusted, candidate)) return candidate;
  }

  return chain[0] ?? peer;
}

interface HealthResult {
  status: number;
  body: string;
}

async function answerHealth(
  incoming: IncomingMessage,
  method: string,
  health: HealthOptions | undefined,
): Promise<HealthResult | null> {
  if (health === undefined || (method !== 'GET' && method !== 'HEAD')) return null;

  const rawUrl = incoming.url ?? '/';
  const queryIndex = rawUrl.indexOf('?');
  const path = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
  const live = health.live ?? '/livez';
  const ready = health.ready ?? '/readyz';

  if (path !== live && path !== ready) return null;

  if (path === live) return { status: 200, body: '{"ok":true}' };

  let ok: boolean;
  try {
    ok = health.readyCheck === undefined ? true : await health.readyCheck();
  } catch {
    ok = false;
  }

  return ok
    ? { status: 200, body: '{"ok":true,"ready":true}' }
    : { status: 503, body: '{"ok":false,"ready":false}' };
}

function writeHealth(outgoing: ServerResponse, result: HealthResult): void {
  outgoing.statusCode = result.status;
  outgoing.setHeader('content-type', 'application/json; charset=utf-8');
  outgoing.setHeader('cache-control', 'no-store');
  applySecurityHeaders(outgoing);
  outgoing.end(result.body);
}

function applySecurityHeaders(outgoing: ServerResponse): void {
  if (!outgoing.hasHeader('x-content-type-options')) {
    outgoing.setHeader('x-content-type-options', 'nosniff');
  }
  if (!outgoing.hasHeader('referrer-policy')) {
    outgoing.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  }
  if (!outgoing.hasHeader('x-frame-options')) {
    outgoing.setHeader('x-frame-options', 'DENY');
  }
}

/**
 * Node-адаптер: превращает http-запрос в Request (или лёгкий объект) и обратно.
 *
 * Ядро ничего не знает про node:http — здесь только мост. Поэтому этот пакет
 * опционален: Bun/Deno используют своё, а те, кому не нужен сервер (CF Workers,
 * тесты), не тащат node:http вообще.
 *
 * `serve()` — единственная точка входа.
 */
function assertLogger(logger: LoggerPort): void {
  const candidate = logger as unknown as Record<string, unknown>;
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    if (typeof candidate[method] !== 'function') {
      throw new TypeError(`serve: logger.${method} должен быть функцией`);
    }
  }
}

export function serve(app: App, options: ListenOptions = {}): ListenHandle {
  const richRequest = options.richRequest === true;
  const run = richRequest ? handleRequest : handleRequestFast;
  const shutdownTimeout = options.shutdownTimeout ?? 10_000;
  const keepAliveTimeout = options.keepAliveTimeout ?? 5_000;
  const headersTimeout = options.headersTimeout ?? 60_000;
  const requestTimeout = options.requestTimeout ?? 300_000;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxHeaderBytes = options.maxHeaderBytes ?? 16 * 1024;
  const securityHeaders = options.securityHeaders !== false;
  const publicOrigin =
    options.publicOrigin === undefined ? REQUEST_ORIGIN : parsePublicOrigin(options.publicOrigin);
  const trustedProxies = createTrustedProxies(options.trustedProxies ?? []);
  const health = options.health;

  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new TypeError('serve: maxBodyBytes должен быть положительным целым числом');
  }

  if (!Number.isSafeInteger(maxHeaderBytes) || maxHeaderBytes < 1024) {
    throw new TypeError('serve: maxHeaderBytes должен быть целым >= 1024');
  }

  if (!Number.isSafeInteger(keepAliveTimeout) || keepAliveTimeout < 0) {
    throw new TypeError('serve: keepAliveTimeout должен быть неотрицательным целым');
  }

  if (!Number.isSafeInteger(headersTimeout) || headersTimeout <= keepAliveTimeout) {
    throw new TypeError('serve: headersTimeout должен быть целым и больше keepAliveTimeout');
  }

  if (!Number.isSafeInteger(requestTimeout) || requestTimeout < 0) {
    throw new TypeError('serve: requestTimeout должен быть неотрицательным целым');
  }

  // Реестр соединений: closeIdleConnections не знает ни про наши стримы, ни
  // (в будущем) про WebSocket. Shutdown ходит по этому реестру, и он же даст
  // честные метрики «сколько соединений открыто».
  const connections = new Map<Socket, ConnectionState>();

  let shuttingDown = false;
  let shutdownPromise: Promise<ShutdownResult> | null = null;
  const shutdownAbort = new AbortController();
  const isShuttingDown = (): boolean => shuttingDown;

  const server = createServer({ maxHeaderSize: maxHeaderBytes }, (incoming, outgoing) => {
    const connection = connections.get(incoming.socket);
    if (connection) connection.state = 'reading';

    const ip = resolveClientIp(incoming, trustedProxies);

    const onState = (state: SocketState): void => {
      if (connection) connection.state = state;
      // После shutdown соединение, ставшее idle (в том числе после SSE,
      // который закрылся по ctx.signal), больше не должно жить в keep-alive.
      if (state === 'idle' && shuttingDown) {
        incoming.socket.destroy();
      }
    };

    // createServer не умеет ждать промисы: ошибка внутри обработчика стала бы
    // unhandled rejection и уронила процесс. Ловим её здесь, а не в ядре —
    // само ядро ошибки хендлеров уже превратило в ответ.
    run(
      app,
      incoming,
      outgoing,
      isShuttingDown,
      onState,
      maxBodyBytes,
      ip,
      securityHeaders,
      health,
      publicOrigin,
      shutdownAbort.signal,
    )
      .catch(() => {
        if (outgoing.headersSent) {
          outgoing.destroy();
          return;
        }
        outgoing.statusCode = 500;
        outgoing.end(JSON.stringify({ ok: false, error: 'Внутренняя ошибка' }));
      })
      .finally(() => {
        if (connection) connection.state = 'idle';
        // Ответ завершился уже во время shutdown (SSE закрылся по сигналу):
        // закрываем keep-alive сокет, иначе дренаж ждёт таймаута.
        if (shuttingDown) incoming.socket.destroy();
      });
  });

  server.keepAliveTimeout = keepAliveTimeout;
  server.headersTimeout = headersTimeout;
  server.requestTimeout = requestTimeout;

  server.on('connection', (socket: Socket) => {
    connections.set(socket, { state: 'idle' });
    socket.once('close', () => {
      connections.delete(socket);
    });
  });

  // Диагностика при старте: WS-роуты есть, а транспорта нет — падаем сразу
  // с подсказкой, а не на первом апгрейде в рантайме.
  if (app.hasWebSocketRoutes() && options.upgrade === undefined) {
    throw new Error(
      'app.ws() зарегистрировал WS-роуты, но WS-транспорт не подключён. ' +
        'Установите @angarika/websocket и передайте serve(app, { ...websocket(app) }).',
    );
  }

  // Логгер меняем только после валидации опций и WS-транспорта: неудачный
  // serve() не должен оставлять приложение с другим logger.
  if (options.logger === false) {
    app.setLogger(nullLogger);
  } else if (options.logger !== undefined) {
    assertLogger(options.logger);
    app.setLogger(options.logger);
  } else if (!app.loggerConfigured) {
    app.setLogger(stdoutLogger());
  }

  const upgradeListener = options.upgrade;

  server.on('upgrade', (incoming: IncomingMessage, socket: Socket, head: Buffer) => {
    if (shuttingDown) {
      socket.destroy();
      return;
    }

    if (upgradeListener === undefined) {
      socket.destroy();
      return;
    }

    const hostResult = parseHostHeader(incoming.headers.host);
    const target = canonicalTarget(incoming.url ?? '/', publicOrigin);

    if (!hostResult.ok || target === null) {
      const body = JSON.stringify({
        ok: false,
        error: 'Некорректный HTTP-запрос',
        code: 'bad_request',
      });
      socket.end(
        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\n` +
          `Content-Type: application/json; charset=utf-8\r\n` +
          `Content-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`,
      );
      return;
    }

    const connection = connections.get(socket);

    const context: UpgradeContext = {
      request: new FastRequest(
        incoming,
        null,
        resolveClientIp(incoming, trustedProxies),
        hostResult.host,
        target.url,
        target.pathname,
      ),
      incoming,
      socket,
      head,
      setState: (state: SocketState): void => {
        if (connection) connection.state = state;
      },
    };

    void Promise.resolve(upgradeListener(context)).catch(() => {
      socket.destroy();
    });
  });

  const readyPromise = (async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };

      server.once('error', onError);
      server.listen(options.port ?? 3000, options.host ?? '0.0.0.0', () => {
        server.off('error', onError);
        options.onReady?.(server);
        resolve();
      });
    });
    try {
      await app.start();
    } catch (error) {
      server.close();
      await app.stop().catch(() => undefined);
      throw error;
    }
  })();

  function forceClose(): void {
    server.closeAllConnections();
    for (const socket of connections.keys()) socket.destroy();
  }

  function shutdown(shutdownOptions: ShutdownOptions = {}): Promise<ShutdownResult> {
    if (shutdownPromise !== null) return shutdownPromise;
    shuttingDown = true;
    // Хендлеры получают ctx.signal и могут завершить SSE/стрим до таймаута.
    shutdownAbort.abort();

    const drained = new Promise<ShutdownResult>((resolve) => {
      let settled = false;
      // Таймер живёт в контейнере: settle() вызывается и до его создания
      // (когда соединений не осталось), а const-переменная в этот момент
      // была бы в TDZ.
      const timerSlot: { value?: ReturnType<typeof setTimeout> } = {};

      const settle = (result: ShutdownResult): void => {
        if (settled) return;
        settled = true;
        if (timerSlot.value !== undefined) clearTimeout(timerSlot.value);
        shutdownOptions.signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const onAbort = (): void => {
        forceClose();
        settle('timeout');
      };

      if (shutdownOptions.signal?.aborted === true) {
        forceClose();
        settle('timeout');
        return;
      }

      shutdownOptions.signal?.addEventListener('abort', onAbort, { once: true });

      server.close();

      // Собственный sweep вместо closeIdleConnections: Node не знает про
      // наши состояния, стримы и (позже) WS. Idle по нашему реестру —
      // единственное надёжное определение; остальным ответ уйдёт с
      // Connection: close и они доработают сами.
      for (const [socket, connection] of connections) {
        if (connection.state === 'idle') {
          socket.destroy();
        }
      }

      const check = (): void => {
        if (connections.size === 0) settle('drained');
      };

      if (connections.size === 0) {
        settle('drained');
        return;
      }

      // Стрим без конца (SSE, прокси) и WS держат in-flight бесконечно,
      // поэтому таймаут — единственный механизм, который гарантирует завершение.
      timerSlot.value = setTimeout(() => {
        forceClose();
        settle('timeout');
      }, shutdownTimeout);

      for (const socket of connections.keys()) socket.once('close', check);
    });
    shutdownPromise = drained.then(async (result) => {
      try {
        await app.stop();
      } catch (error) {
        app.logger.error('app.stop', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return result;
    });

    return shutdownPromise;
  }

  return {
    server,
    get port(): number {
      const address = server.address();
      if (typeof address === 'object' && address !== null) return address.port;
      return options.port ?? 3000;
    },
    ready: () => readyPromise,
    shutdown,
    stats(): ListenStats {
      const states: Record<SocketState, number> = {
        idle: 0,
        reading: 0,
        writing: 0,
        streaming: 0,
        ws: 0,
      };
      let inFlight = 0;

      for (const connection of connections.values()) {
        states[connection.state] += 1;

        if (
          connection.state === 'reading' ||
          connection.state === 'writing' ||
          connection.state === 'streaming'
        ) {
          inFlight += 1;
        }
      }

      return { connections: connections.size, inFlight, states };
    },
  };
}
