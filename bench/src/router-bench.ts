import { Router } from '@angarika/backend-core';

/**
 * Изолированный матчинг: без Context, логирования и Fetch-моста.
 * Нужен, чтобы решить, стоят ли аллокации split/params правки.
 */

const router = new Router();

for (let i = 0; i < 100; i += 1) {
  router.add('GET', `/route${String(i)}`, () => 'route');
}
router.add('GET', '/users/:id', () => 'user');
router.add('GET', '/files/*', () => 'file');

const CASES = [
  { name: '/route50', path: '/route50' },
  { name: '/users/42', path: '/users/42' },
  { name: '/missing', path: '/missing' },
];

const ITERATIONS = 1_000_000;
const WARMUP = 100_000;

function percentile(sorted: number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

for (const item of CASES) {
  for (let i = 0; i < WARMUP; i += 1) router.match('GET', item.path);

  const samples: number[] = [];

  for (let i = 0; i < ITERATIONS; i += 1) {
    const started = performance.now();
    router.match('GET', item.path);
    samples.push(performance.now() - started);
  }

  samples.sort((a, b) => a - b);
  console.log(
    `${item.name}: p50 ${(percentile(samples, 0.5) * 1000).toFixed(3)} µs, ` +
      `p99 ${(percentile(samples, 0.99) * 1000).toFixed(3)} µs`,
  );
}
