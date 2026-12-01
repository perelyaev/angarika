import { createApp, type RequestLike } from '@angarika/backend-core';

/**
 * Сколько стоит ядро в fast-режиме без сети: handle(RequestLike) → RawResponse.
 * Если здесь десятки тысяч rps, а по сети — десять, оптимизировать надо адаптер.
 */

const app = createApp();
app.get('/', (ctx) => ctx.text('ok'));
app.get('/json', () => ({ ok: true }));
app.get('/users/:id', (ctx) => ({ id: ctx.params.id }));

for (let i = 0; i < 100; i += 1) {
  app.get(`/route${String(i)}`, () => 'route');
}

function fake(pathname: string): RequestLike {
  return {
    url: `http://localhost${pathname}`,
    pathname,
    method: 'GET',
    headers: {
      get: () => null,
      has: () => false,
    },
    text: () => Promise.resolve(''),
  };
}

const N = Number(process.env.N ?? 100_000);
const WARMUP = 10_000;

async function bench(name: string, call: () => Promise<unknown>): Promise<void> {
  for (let i = 0; i < WARMUP; i += 1) await call();

  const started = performance.now();
  for (let i = 0; i < N; i += 1) await call();
  const elapsed = performance.now() - started;

  console.log(
    `${name.padEnd(26)} ${String(Math.round(N / (elapsed / 1000))).padStart(7)} rps   ${((elapsed / N) * 1000).toFixed(2).padStart(6)} мкс`,
  );
}

await bench('handle / (text)', async () => app.handle(fake('/')));
await bench('handle /json', async () => app.handle(fake('/json')));
await bench('handle /users/42', async () => app.handle(fake('/users/42')));
await bench('handle /route50', async () => app.handle(fake('/route50')));
await bench('handle 404', async () => app.handle(fake('/missing')));
