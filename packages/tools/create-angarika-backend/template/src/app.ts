import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';

const app = createApp()
  .get('/', () => ({ ok: true, service: '{{name}}' }))
  .get('/hello/:name', (ctx) => ({ hello: ctx.params['name'] ?? 'world' }));

const handle = listen(app, {
  port: Number(process.env['PORT'] ?? 3000),
  host: '127.0.0.1',
});

await handle.ready();
console.log(`{{name}}: http://127.0.0.1:${String(handle.port)}`);
