import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

const port = Number(process.env.PORT ?? 4000);
const withMiddleware = process.env.MIDDLEWARE === '1';

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    request.on('error', (error) => {
      reject(error);
    });
  });
}

function json(response: ServerResponse, payload: unknown): void {
  response.setHeader('content-type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(payload));
}

function text(response: ServerResponse, payload: string): void {
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  response.end(payload);
}

/**
 * Эталон без фреймворка: тот же набор маршрутов, но руками.
 * Если Angarika сильно медленнее — значит оверхед в нашей обёртке, а не в Node.
 */
const server = createServer((request, response) => {
  if (withMiddleware) {
    // Три пустых вызова — грубая, но честная оценка стоимости цепочки.
    for (let i = 0; i < 3; i += 1) {
      /* pass */
    }
  }

  const url = request.url ?? '/';

  if (request.method === 'GET') {
    if (url === '/') {
      text(response, 'ok');
      return;
    }
    if (url === '/json') {
      json(response, { ok: true });
      return;
    }
    if (url.startsWith('/users/')) {
      json(response, { id: url.slice('/users/'.length) });
      return;
    }
    if (url.startsWith('/route')) {
      text(response, 'route');
      return;
    }
  }

  if (request.method === 'POST' && url === '/echo') {
    void readBody(request)
      .then((body) => {
        json(response, JSON.parse(body.toString('utf8')) as unknown);
      })
      .catch(() => {
        response.statusCode = 400;
        response.end();
      });
    return;
  }

  response.statusCode = 404;
  response.end();
});

server.listen(port);
