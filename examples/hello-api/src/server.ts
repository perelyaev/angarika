import { createApp } from '@angarika/core';
import { serve } from '@angarika/node';

const app = createApp();

app.get('/health', () => ({ ok: true }));
app.get('/hello/:name', (ctx) => ({ hello: ctx.params.name }));

const port = Number(process.env.PORT ?? 3000);
const server = serve(app, { port });
await server.ready();
console.log(`Hello API is ready at http://localhost:${String(port)}`);

const stop = async (): Promise<void> => {
  const result = await server.shutdown();
  process.exit(result === 'drained' ? 0 : 1);
};

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
