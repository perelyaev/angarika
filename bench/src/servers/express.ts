import express from 'express';

const port = Number(process.env.PORT ?? 4000);

const app = express();

if (process.env.MIDDLEWARE === '1') {
  const pass: express.RequestHandler = (_request, _response, next) => {
    next();
  };
  app.use(pass, pass, pass);
}

app.get('/', (_request, response) => {
  response.type('text/plain').send('ok');
});

app.get('/json', (_request, response) => {
  response.json({ ok: true });
});

app.get('/users/:id', (request, response) => {
  response.json({ id: request.params.id });
});

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, (_request, response) => {
    response.send('route');
  });
}

app.post('/echo', express.json(), (request, response) => {
  response.json(request.body);
});

app.listen(port);
