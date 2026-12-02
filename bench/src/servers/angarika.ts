import { createApp, type Middleware } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';
import { z } from 'zod';

const port = Number(process.env.PORT ?? 4000);

const app = createApp();

// Флаг включается только для сценария с цепочкой middleware — иначе он
// влиял бы на все замеры и сравнение было бы нечестным.
if (process.env.MIDDLEWARE === '1') {
  const pass: Middleware = async (_ctx, next) => {
    await next();
  };
  app.use(pass, pass, pass);
}

app.get('/', (ctx) => ctx.text('ok'));
app.get('/json', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

// Сотня статических маршрутов — проверяем, что trie не деградирует на объёме.
for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, () => 'route');
}

app.post('/echo', (ctx) => ctx.body);

const echoSchema = z.object({ text: z.string().min(1) });
app.post('/validated', {
  body: echoSchema,
  handler: (ctx) => ctx.body,
});

listen(app, { port });
