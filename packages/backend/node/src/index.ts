import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { App, RequestLike } from '@angarika/backend-core';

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
      resolve(Buffer.concat(chunks));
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
  const buffer = Buffer.from(await response.arrayBuffer());

  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => outgoing.setHeader(key, value));

  // Без Content-Length Node включает chunked: лишние заголовки и обработка
  // на клиенте. Если размер известен — сообщаем его.
  if (!response.headers.has('content-length') && hasBody(response.status)) {
    outgoing.setHeader('content-length', buffer.length);
  }

  outgoing.end(buffer);
}

/**
 * Лёгкий request для быстрого режима: только то, что реально использует ядро.
 * Заголовки читаются лениво из сырого объекта — без копирования в Headers.
 */
function fastRequest(incoming: IncomingMessage, body: Buffer | null): RequestLike {
  const rawHeaders = incoming.headers;

  return {
    url: `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
    method: incoming.method ?? 'GET',
    headers: {
      get(name: string): string | null {
        const value = rawHeaders[name.toLowerCase()];
        if (value === undefined) return null;
        return Array.isArray(value) ? value.join(', ') : value;
      },
      has(name: string): boolean {
        return rawHeaders[name.toLowerCase()] !== undefined;
      },
    },
    text: () => Promise.resolve(body?.toString('utf8') ?? ''),
  };
}

async function handleRequestFast(
  app: App,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const method = incoming.method ?? 'GET';
  const mayHaveBody = method !== 'GET' && method !== 'HEAD';
  const body = mayHaveBody ? await readBody(incoming) : null;

  const raw = await app.handle(fastRequest(incoming, body));

  outgoing.statusCode = raw.status;
  for (const [key, value] of raw.headers) {
    outgoing.setHeader(key, value);
  }

  // Явный Content-Length избавляет от chunked: размер тела нам уже известен.
  if (raw.body !== null && hasBody(raw.status) && !hasHeader(raw.headers, 'content-length')) {
    outgoing.setHeader(
      'content-length',
      typeof raw.body === 'string' ? Buffer.byteLength(raw.body) : raw.body.byteLength,
    );
  }

  outgoing.end(raw.body ?? undefined);
}

/** У 204 и 304 тела нет — Content-Length для них не ставим. */
function hasBody(status: number): boolean {
  return status !== 204 && status !== 304;
}

function hasHeader(headers: readonly (readonly [string, string])[], name: string): boolean {
  return headers.some(([key]) => key.toLowerCase() === name);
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
