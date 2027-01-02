import { serve } from '@angarika/node';
import { app } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const server = serve(app, { port });
await server.ready();
console.log(`agent example: http://127.0.0.1:${String(port)}`);
console.log('MCP over stdio: npm run mcp');

const stop = async (): Promise<void> => {
  const result = await server.shutdown();
  process.exit(result === 'drained' ? 0 : 1);
};

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
