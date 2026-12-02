import { createApp } from '@angarika/backend-core';
import { listen } from '@angarika/backend-node';
import { z } from 'zod';

const port = Number(process.env.PORT ?? 4000);

const app = createApp();

if (process.env.MIDDLEWARE === '1') {
  const pass = async (_ctx: unknown, next: () => Promise<void>): Promise<void> => {
    await next();
  };
  app.use(pass, pass, pass);
}

app.get('/', (ctx) => ctx.text('ok'));
app.get('/json', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, () => 'route');
}

// Пара для замера цены валидации: одинаковый путь, различие только в схеме.
app.post('/echo', (ctx) => ctx.body);

const echoSchema = z.object({ text: z.string().min(1) });
app.post('/validated', {
  body: echoSchema,
  handler: (ctx) => ctx.body,
});

// Тот же код, что angarika.ts, но с включённым быстрым путём:
// без настоящего Request и без Response на каждый запрос.
listen(app, { port, fast: true });
