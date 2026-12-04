import { listen } from '@angarika/backend-node';
import { upgradeWebSockets } from '@angarika/backend-node-ws';
import { createDemoApp } from './app.js';

const app = createDemoApp();
const handle = listen(app, {
  port: Number(process.env.PORT ?? 8787),
  host: '127.0.0.1',
  shutdownTimeout: 5000,
  upgrade: upgradeWebSockets(app),
});

await handle.ready();
console.log(`demo: http://127.0.0.1:${String(handle.port)}`);
