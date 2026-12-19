import { createServer, type Server } from 'node:http';
import type { Metrics } from '@angarika/core';

export interface MetricsServer {
  server: Server;
  close(): Promise<void>;
}

/** Только loopback: публичный /metrics не отдаём. */
export function startMetricsServer(
  metrics: Metrics,
  port = 9464,
  host = '127.0.0.1',
): MetricsServer {
  if (!Number.isSafeInteger(port) || port <= 0) {
    throw new TypeError('metrics: port должен быть положительным целым');
  }

  const server = createServer((request, response) => {
    if (request.url !== '/' && request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
    response.end(metrics.render());
  });

  server.listen(port, host);
  // Вспомогательный listener не должен ронять сайт при EADDRINUSE.
  server.on('error', () => {
    server.close();
  });

  return {
    server,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      }),
  };
}
