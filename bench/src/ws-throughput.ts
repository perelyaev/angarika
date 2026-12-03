import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import WebSocket from 'ws';

/**
 * Бенч WS-эха: базовая линия парсера фреймов (11a).
 *
 * MODE=server — поднимает эхо-сервер и живёт до SIGTERM (можно снимать
 * --cpu-prof). MODE=client — гоняет сетку размеров фрейма против сервера.
 */

const mode = process.env.MODE ?? 'client';
const port = Number(process.env.PORT ?? 4800);
const host = '127.0.0.1';

if (mode === 'server') {
  const app = createApp().ws('/echo', (socket) => {
    socket.onMessage((data) => {
      socket.send(data);
    });
  });

  const handle = listen(app, { port, host, upgrade: upgradeWebSockets(app) });
  await handle.ready();
  console.log(`ws echo server on ws://${host}:${String(port)}`);

  const stop = (): void => {
    void handle.shutdown().then(() => {
      process.exit(0);
    });
  };

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} else {
  await runClient();
}

async function runClient(): Promise<void> {
  const sizes = (process.env.SIZES ?? '16,256,65536').split(',').map(Number);
  const connections = Number(process.env.CONNECTIONS ?? 8);
  const duration = Number(process.env.DURATION ?? 3000);
  const windowSize = Number(process.env.WINDOW ?? 32);

  for (const size of sizes) {
    const messages = await measure(size, connections, duration, windowSize);
    const perSecond = messages / (duration / 1000);
    const megabytes = (perSecond * size) / (1024 * 1024);

    console.log(
      `${String(size).padStart(6)} B: ${String(Math.round(perSecond)).padStart(8)} msg/s, ` +
        `${megabytes.toFixed(1).padStart(7)} MB/s`,
    );
  }
}

function measure(
  size: number,
  connections: number,
  duration: number,
  windowSize: number,
): Promise<number> {
  const payload = 'x'.repeat(size);
  // Крупные фреймы держим малым окном: иначе клиент копит гигабайты в буфере.
  const window = size > 16384 ? Math.min(windowSize, 4) : windowSize;

  let received = 0;
  const clients: WebSocket[] = [];

  const ready = Promise.all(
    Array.from({ length: connections }, () => {
      return new Promise<void>((resolve, reject) => {
        const client = new WebSocket(`ws://${host}:${String(port)}/echo`);
        clients.push(client);

        client.on('open', () => {
          for (let index = 0; index < window; index += 1) client.send(payload);
          resolve();
        });

        client.on('message', () => {
          received += 1;
          client.send(payload);
        });

        client.on('error', reject);
      });
    }),
  );

  return ready.then(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, duration);
    });

    for (const client of clients) client.terminate();

    return received;
  });
}
