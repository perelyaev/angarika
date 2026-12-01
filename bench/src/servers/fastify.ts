import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';

const port = Number(process.env.PORT ?? 4000);

const app = Fastify({ logger: false });

if (process.env.MIDDLEWARE === '1') {
  // В Fastify 5 connect-middleware убрали, поэтому цепочку эмулируем хуком:
  // для замера стоимости «лишних» вызовов перед обработчиком этого достаточно.
  const pass = (_request: FastifyRequest, _reply: FastifyReply, done: () => void): void => {
    done();
  };
  app.addHook('onRequest', pass);
  app.addHook('onRequest', pass);
  app.addHook('onRequest', pass);
}

app.get('/', (_request, reply) => {
  reply.type('text/plain');
  return 'ok';
});

app.get('/json', () => ({ ok: true }));

app.get('/users/:id', (request) => ({ id: (request.params as { id: string }).id }));

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, () => 'route');
}

app.post('/echo', (request) => request.body);

await app.listen({ port });
