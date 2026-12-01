import { createApp } from '@angarika/backend-core';

/**
 * Микро-бенч ядра без HTTP: отделяет стоимость App.fetch от адаптера.
 * Если здесь десятки тысяч rps, а по сети — девять, виноват адаптер, и наоборот.
 */

const app = createApp();
app.get('/json', () => ({ ok: true }));
app.get('/', (ctx) => ctx.text('ok'));

const ITERATIONS = Number(process.env.N ?? 100_000);
const WARMUP = 10_000;

async function bench(name: string, call: () => Promise<unknown>): Promise<void> {
  for (let i = 0; i < WARMUP; i += 1) {
    await call();
  }

  const started = performance.now();

  for (let i = 0; i < ITERATIONS; i += 1) {
    await call();
  }

  const elapsed = performance.now() - started;
  const rps = Math.round(ITERATIONS / (elapsed / 1000));
  const micros = (elapsed / ITERATIONS) * 1000;

  console.log(
    `${name.padEnd(34)} ${String(rps).padStart(7)} rps   ${micros.toFixed(2).padStart(6)} мкс/запрос`,
  );
}

await bench('fetch /json + read body', async () => {
  const response = await app.fetch(new Request('http://localhost/json'));
  await response.arrayBuffer();
});

await bench('fetch /json (тело не читаем)', async () => {
  await app.fetch(new Request('http://localhost/json'));
});

await bench('fetch / (text)', async () => {
  const response = await app.fetch(new Request('http://localhost/'));
  await response.arrayBuffer();
});

await bench('fetch 404', async () => {
  await app.fetch(new Request('http://localhost/missing'));
});
