import { createServer, type Server } from 'node:http';
import type { RequestMetricsPort } from '@angarika/backend-core';

const BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];

/** Prometheus text format 0.0.4 без зависимостей. */
export class Metrics implements RequestMetricsPort {
  readonly #requests = new Map<string, number>();
  readonly #buckets = BUCKETS.map(() => 0);
  readonly #version: string;
  #count = 0;
  #sum = 0;

  constructor(version = '0.0.0') {
    this.#version = version;
  }

  recordRequest(status: number, durationMs: number, channel: string, method: string): void {
    this.#bump(
      `angarika_http_requests_total{method="${method}",status="${String(status)}",channel="${channel}"}`,
    );
    this.#count += 1;
    this.#sum += durationMs;

    for (let index = 0; index < BUCKETS.length; index += 1) {
      const bucket = BUCKETS[index];
      if (bucket !== undefined && durationMs <= bucket) {
        this.#buckets[index] = (this.#buckets[index] ?? 0) + 1;
      }
    }
  }

  recordContact(result: 'sent' | 'honeypot' | 'error'): void {
    this.#bump(`angarika_contact_messages_total{result="${result}"}`);
  }

  render(): string {
    const lines: string[] = [
      '# HELP angarika_build_info Build version',
      '# TYPE angarika_build_info gauge',
      `angarika_build_info{version="${this.#version}"} 1`,
      '# HELP angarika_contact_messages_total Contact form results',
      '# TYPE angarika_contact_messages_total counter',
      '# HELP angarika_http_requests_total HTTP-запросы по методу, статусу и каналу',
      '# TYPE angarika_http_requests_total counter',
    ];

    for (const [line, value] of [...this.#requests].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`${line} ${String(value)}`);
    }

    lines.push(
      '# HELP angarika_http_request_duration_ms Длительность обработки запроса, мс',
      '# TYPE angarika_http_request_duration_ms histogram',
    );
    for (let index = 0; index < BUCKETS.length; index += 1) {
      const bucket = BUCKETS[index] ?? 0;
      lines.push(
        `angarika_http_request_duration_ms_bucket{le="${String(bucket)}"} ${String(this.#buckets[index] ?? 0)}`,
      );
    }
    lines.push(`angarika_http_request_duration_ms_bucket{le="+Inf"} ${String(this.#count)}`);
    lines.push(`angarika_http_request_duration_ms_sum ${String(this.#sum)}`);
    lines.push(`angarika_http_request_duration_ms_count ${String(this.#count)}`);

    return `${lines.join('\n')}\n`;
  }

  #bump(key: string): void {
    this.#requests.set(key, (this.#requests.get(key) ?? 0) + 1);
  }
}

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
  server.on('error', (error) => {
    console.error(`metrics listener: ${error.message}`);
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
