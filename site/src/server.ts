import { listen } from '@angarika/backend-node';
import { createSiteApp } from './app.js';

const app = createSiteApp();
const handle = listen(app, {
  port: Number(process.env.PORT ?? 8080),
  host: '127.0.0.1',
  shutdownTimeout: 5000,
});

await handle.ready();
console.log(`site: http://127.0.0.1:${String(handle.port)}`);
