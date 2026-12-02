import { once } from 'node:events';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { App, HeadersLike, RawBody, RequestLike } from '@angarika/backend-core';

export interface ListenOptions {
  port?: number;
  host?: string;
  /**
   * Быстрый режим: не создаём настоящий Request и не собираем Response —
   * передаём ядру лёгкий объект, а «сырой» ответ пишем в сокет напрямую.
   *
   * По умолчанию выключен: он даёт скорость, но ctx.request — не полный
   * Request (нет clone(), formData(), signal и т.п.). Включай осознанно.
   */
  fast?: boolean;
  onReady?: (server: Server) => void;
}

/**
 * Собираем тело запроса целиком.
 *
 * Так проще жить: Fetch API требует уже готовый BodyInit, а потоковый мост
 * node:http → ReadableStream добавим отдельно, когда появится загрузка файлов.
 */
function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => {
      // Один чанк — обычный случай для JSON: не копируем через concat.
      resolve(chunks.length === 1 ? (chunks[0] ?? Buffer.alloc(0)) : Buffer.concat(chunks));
    });
    // Не отдаём промис наружу: reject должен быть вызван, иначе запрос повиснет.
    request.on('error', (error) => {
      reject(error);
    });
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
): Promise<void> {
  // У GET/HEAD тела не бывает, а подписка на 'data'/'end' — это лишний тик
  // event loop на каждый запрос. На бенчмарке это стоило ~половины скорости.
  const method = incoming.method ?? 'GET';
  const mayHaveBody = method !== 'GET' && method !== 'HEAD';
  const body = mayHaveBody ? await readBody(incoming) : null;

  const request = new Request(
    `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
    {
      method,
      headers: toHeaders(incoming),
      ...(body !== null && body.length > 0 ? { body } : {}),
      duplex: 'half',
    },
  );

  const response = await app.fetch(request);
  const skipBody = method === 'HEAD' || response.body === null;

  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => outgoing.setHeader(key, value));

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

  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (!outgoing.write(chunk)) {
        await once(outgoing, 'drain');
      }
    }
    outgoing.end();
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
  readonly pathname: string;
  readonly method: string;

  readonly #rawHeaders: IncomingHttpHeaders;
  readonly #body: Buffer | null;
  #headers: HeadersLike | undefined;

  constructor(incoming: IncomingMessage, body: Buffer | null) {
    this.#rawHeaders = incoming.headers;
    this.#body = body;

    const rawUrl = incoming.url ?? '/';
    const queryIndex = rawUrl.indexOf('?');

    this.url = `http://${incoming.headers.host ?? 'localhost'}${rawUrl}`;
    // Путь отдаём готовым: ядру не нужно парсить URL ради pathname.
    this.pathname = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);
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

  text(): Promise<string> {
    return Promise.resolve(this.#body?.toString('utf8') ?? '');
  }
}

async function handleRequestFast(
  app: App,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const method = incoming.method ?? 'GET';
  const mayHaveBody = method !== 'GET' && method !== 'HEAD';
  const body = mayHaveBody ? await readBody(incoming) : null;

  const raw = await app.handle(new FastRequest(incoming, body));

  // Заголовки собираем в объект и отдаём одним writeHead: меньше вызовов,
  // и Node сам решает, как их сериализовать.
  const headers = collectHeaders(raw.headers);
  // Для HEAD заголовки как у GET (включая Content-Length), но тело не отправляем.
  const hasResponseBody = raw.body !== null;
  const skipBody = method === 'HEAD' || !hasResponseBody;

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

  await writeBody(outgoing, raw.body);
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
async function writeBody(outgoing: ServerResponse, body: RawBody): Promise<void> {
  if (body === null) {
    outgoing.end();
    return;
  }

  if (typeof body === 'string' || body instanceof Uint8Array) {
    outgoing.end(body);
    return;
  }

  // Поток: не собираем ответ в памяти. Если клиент отвалился — прекращаем.
  try {
    for await (const chunk of body) {
      if (!outgoing.write(chunk)) {
        await once(outgoing, 'drain');
      }
    }
    outgoing.end();
  } catch {
    outgoing.destroy();
  }
}

/** У 204 и 304 тела нет — Content-Length для них не ставим. */
function hasBody(status: number): boolean {
  return status !== 204 && status !== 304;
}

/**
 * Node-адаптер: превращает http-запрос в Request (или лёгкий объект) и обратно.
 *
 * Ядро ничего не знает про node:http — здесь только мост. Поэтому этот пакет
 * опционален: Bun/Deno используют своё, а те, кому не нужен сервер (CF Workers,
 * тесты), не тащат node:http вообще.
 */
export function listen(app: App, options: ListenOptions = {}): Server {
  const run = options.fast === true ? handleRequestFast : handleRequest;

  const server = createServer((incoming, outgoing) => {
    // createServer не умеет ждать промисы: ошибка внутри обработчика стала бы
    // unhandled rejection и уронила процесс. Ловим её здесь, а не в ядре —
    // само ядро ошибки хендлеров уже превратило в ответ.
    run(app, incoming, outgoing).catch(() => {
      if (outgoing.headersSent) {
        outgoing.destroy();
        return;
      }
      outgoing.statusCode = 500;
      outgoing.end(JSON.stringify({ ok: false, error: 'Внутренняя ошибка' }));
    });
  });

  server.listen(options.port ?? 3000, options.host ?? '0.0.0.0', () => options.onReady?.(server));
  return server;
}
