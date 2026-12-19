import { serve } from '@angarika/node';
import { app } from './app.js';

const port = Number(process.env['PORT'] ?? 3000);
if (!Number.isSafeInteger(port) || port <= 0) {
  throw new Error('PORT должен быть положительным целым');
}

const handle = serve(app, {
  port,
  host: process.env['HOST'] ?? '127.0.0.1',
});

await handle.ready();
console.log(`{{name}}: http://127.0.0.1:${String(handle.port)}`);

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  await handle.shutdown();
  process.exit(0);
};

process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
