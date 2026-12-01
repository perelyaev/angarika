import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { App } from './app.js';

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function toHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, raw] of Object.entries(request.headers)) {
    if (raw === undefined) continue;
    headers.set(key, Array.isArray(raw) ? raw.join(', ') : String(raw));
  }
  return headers;
}

/**
 * Node-адаптер: превращает http-запрос в стандартный Request и Response.
 * Тот же App можно позже запустить на Bun/Deno/Workers без изменений.
 */
export function listen(
  app: App,
  options: { port?: number; host?: string; onReady?: (server: Server) => void } = {},
): Server {
  const server = createServer(async (incoming: IncomingMessage, outgoing: ServerResponse) => {
    try {
      const body = await readBody(incoming);
      const request = new Request(
        `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
        {
          method: incoming.method ?? 'GET',
          headers: toHeaders(incoming),
          ...(body.length > 0 ? { body } : {}),
          duplex: 'half',
        } as RequestInit,
      );

      const response = await app.fetch(request);
      outgoing.statusCode = response.status;
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.statusCode = 500;
      outgoing.end(JSON.stringify({ ok: false, error: 'Внутренняя ошибка' }));
    }
  });

  server.listen(options.port ?? 3000, options.host ?? '0.0.0.0', () => options.onReady?.(server));
  return server;
}
