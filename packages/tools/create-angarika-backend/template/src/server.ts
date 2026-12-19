import { serve } from '@angarika/node';
import { app } from './app.js';

const port = Number(process.env['PORT'] ?? 3000);
if (!Number.isSafeInteger(port) || port <= 0) {
  throw new Error('PORT должен быть положительным целым');
}

const host = process.env['HOST'] ?? '127.0.0.1';
const listenHost = host === '' ? '127.0.0.1' : host;
const displayHost = listenHost.includes(':') ? `[${listenHost}]` : listenHost;

const handle = serve(app, { port, host: listenHost });

await handle.ready();
console.log(`{{name}}: http://${displayHost}:${String(handle.port)}`);

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  const outcome = await handle.shutdown();
  // timeout — часть соединений закрыта принудительно; это не успешный drain.
  process.exit(outcome === 'timeout' ? 1 : 0);
};

process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
