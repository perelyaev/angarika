import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 4000);

/**
 * Шаг выбирается по пути: /s3 → шаг 3. Так все замеры идут в одном процессе
 * и одинаковых условиях — иначе шум машины съедает разницу между вариантами.
 */
function stepFromUrl(url: string): number {
  const match = /^\/s(\d+)/.exec(url);
  if (match?.[1] !== undefined) return Number(match[1]);
  return Number(process.env.STEP ?? 4);
}

/**
 * Диагностика по шагам: каждый шаг добавляет одну часть Fetch-моста.
 *  1 — только ServerResponse (эталон)
 *  2 — + построение Headers из входящих заголовков
 *  3 — + new Request(...)
 *  4 — + new Response + arrayBuffer
 *  5 — + new Response, но без чтения тела (пишем готовую строку)
 *  6 — + Request без duplex: вклад duplex в цену
 *  7 — минимальный Request без init (только URL)
 *  8 — + Response.stream → pipe в сокет, без промежуточного Buffer
 */
const server = createServer((incoming, outgoing) => {
  void (async () => {
    // Вежливое завершение: при kill() на Windows профиль CPU-профайлера
    // не успевает записаться, а при штатном exit — успевает.
    if ((incoming.url ?? '/') === '/shutdown') {
      outgoing.end('bye');
      setTimeout(() => {
        process.exit(0);
      }, 50);
      return;
    }

    const step = stepFromUrl(incoming.url ?? '/');

    if (step === 1) {
      outgoing.setHeader('content-type', 'application/json; charset=utf-8');
      outgoing.end('{"ok":true}');
      return;
    }

    const headers = new Headers();
    for (const [key, raw] of Object.entries(incoming.headers)) {
      if (raw === undefined) continue;
      headers.set(key, Array.isArray(raw) ? raw.join(', ') : raw);
    }

    let path = '/json';

    if (step === 7) {
      // Совсем без init: минимальный конструктор Request.
      const request = new Request(
        `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
      );
      path = new URL(request.url).pathname;
    } else if (step >= 3) {
      const init: RequestInit & { duplex?: string } = {
        method: incoming.method ?? 'GET',
        headers,
      };
      // Шаг 6 — тот же Request, но без duplex: проверяем его вклад.
      if (step !== 6) {
        init.duplex = 'half';
      }
      const request = new Request(
        `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
        init,
      );
      path = new URL(request.url).pathname;
    }

    const payload = JSON.stringify({ ok: true, path });

    if (step === 2) {
      outgoing.setHeader('content-type', 'application/json; charset=utf-8');
      outgoing.end(payload);
      return;
    }

    if (step === 5) {
      const response = new Response(payload, {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
      response.headers.set('x-request-id', 'bench');
      outgoing.statusCode = response.status;
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      outgoing.end(payload);
      return;
    }

    if (step === 8) {
      // Читаем тело Response потоком и пишем в сокет без промежуточного Buffer.
      const { Readable } = await import('node:stream');
      const response = new Response(payload, {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
      response.headers.set('x-request-id', 'bench');
      outgoing.statusCode = response.status;
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));

      if (response.body === null) {
        outgoing.end();
      } else {
        Readable.fromWeb(response.body).pipe(outgoing);
      }
      return;
    }

    const response = new Response(payload, {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
    response.headers.set('x-request-id', 'bench');

    outgoing.statusCode = response.status;
    response.headers.forEach((value, key) => outgoing.setHeader(key, value));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  })();
});

server.listen(port);
