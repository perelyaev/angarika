import { createApp } from '@angarika/core';
import { z } from 'zod';

const Hello = z.object({ name: z.string().min(1) });

export const app = createApp()
  .get('/', () => ({ ok: true, service: '{{name}}' }))
  .get('/health', () => ({ ok: true }))
  .get('/hello/:name', (ctx) => ({ hello: ctx.params['name'] ?? 'world' }))
  .post('/hello', {
    body: Hello,
    handler: (ctx) => ({ hello: ctx.body.name }),
  });

export default app;
