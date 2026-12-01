import { serve } from '@hono/node-server';
import { Hono } from 'hono';

const port = Number(process.env.PORT ?? 4000);

const app = new Hono();

if (process.env.MIDDLEWARE === '1') {
  const pass = async (_c: unknown, next: () => Promise<void>): Promise<void> => {
    await next();
  };
  app.use('*', pass, pass, pass);
}

app.get('/', (c) => c.text('ok'));
app.get('/json', (c) => c.json({ ok: true }));
app.get('/users/:id', (c) => c.json({ id: c.req.param('id') }));

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, (c) => c.text('route'));
}

app.post('/echo', async (c) => c.json(await c.req.json()));

serve({ fetch: app.fetch, port });
