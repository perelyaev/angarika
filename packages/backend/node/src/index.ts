import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { App } from '@angarika/backend-core';

export interface ListenOptions {
  port?: number;
  host?: string;
  onReady?: (server: Server) => void;
}

/**
 * Собираем тело запроса целиком.
 *
 * Так проще жить: Fetch API требует уже готовый BodyInit, а потоковый мост
 * node:http → ReadableStream добавим отдельно, когда появится загрузка файлов.
 * Сейчас важнее перенести адаптер из ядра, не меняя поведение.
 */
function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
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

  outgoing.statusCode = response.status;
  response.headers.forEach((value, key) => outgoing.setHeader(key, value));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

/**
 * Node-адаптер: превращает http-запрос в стандартный Request, а ответ — обратно.
 *
 * Ядро ничего не знает про node:http — здесь только мост. Поэтому этот пакет
 * опционален: Bun/Deno используют своё, а те, кому не нужен сервер (CF Workers,
 * тесты), не тащат node:http вообще.
 */
export function listen(app: App, options: ListenOptions = {}): Server {
  const server = createServer((incoming, outgoing) => {
    // createServer не умеет ждать промисы: ошибка внутри обработчика стала бы
    // unhandled rejection и уронила процесс. Ловим её здесь, а не в ядре —
    // само ядро ошибки хендлеров уже превратило в Response.
    handleRequest(app, incoming, outgoing).catch(() => {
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
