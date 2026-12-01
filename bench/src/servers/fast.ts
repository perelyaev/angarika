import { createServer, type IncomingMessage } from 'node:http';
import { createApp } from '@angarika/backend-core';

const port = Number(process.env.PORT ?? 4000);

const app = createApp();
app.get('/', (ctx) => ctx.text('ok'));
app.get('/json', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, () => 'route');
}

app.post('/echo', (ctx) => ctx.body);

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

/**
 * Эксперимент: отдаём ядру не настоящий Request, а лёгкий объект с тем же
 * минимумом (url, method, headers.get, text). Проверяем, сколько стоит
 * честный Fetch-контракт в горячем пути.
 */
function fastRequest(incoming: IncomingMessage, body: Buffer | null): Request {
  const url = `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`;
  const method = incoming.method ?? 'GET';
  const rawHeaders = incoming.headers;

  let bodyText: string | null = null;
  const readText = (): Promise<string> =>
    Promise.resolve((bodyText ??= body?.toString('utf8') ?? ''));

  const headers = {
    get(name: string): string | null {
      const value = rawHeaders[name.toLowerCase()];
      if (value === undefined) return null;
      return Array.isArray(value) ? value.join(', ') : value;
    },
    has(name: string): boolean {
      return rawHeaders[name.toLowerCase()] !== undefined;
    },
  };

  return {
    url,
    method,
    headers,
    text: readText,
    json: (): Promise<unknown> => readText().then((text) => JSON.parse(text) as unknown),
    arrayBuffer: (): Promise<ArrayBuffer> => {
      const buffer = body ?? Buffer.alloc(0);
      return Promise.resolve(
        buffer.buffer.slice(
          buffer.byteOffset,
          buffer.byteOffset + buffer.byteLength,
        ) as ArrayBuffer,
      );
    },
  } as unknown as Request;
}

const server = createServer((incoming, outgoing) => {
  void (async () => {
    const method = incoming.method ?? 'GET';
    const mayHaveBody = method !== 'GET' && method !== 'HEAD';
    const body = mayHaveBody ? await readBody(incoming) : null;

    const response = await app.fetch(fastRequest(incoming, body));

    outgoing.statusCode = response.status;
    response.headers.forEach((value, key) => outgoing.setHeader(key, value));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  })().catch(() => {
    outgoing.statusCode = 500;
    outgoing.end();
  });
});

server.listen(port);
