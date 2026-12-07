import { createMemoryRateLimit } from '@angarika/backend-rate-limit';

const KEYS = 100_000;
const CALLS = 200_000;
const limiter = createMemoryRateLimit({ sweepEvery: 1000 });

for (let i = 0; i < KEYS; i += 1) {
  await limiter.consume(`k${String(i)}`, { limit: 10, windowMs: 60_000 });
}

const durations: number[] = [];
for (let i = 0; i < CALLS; i += 1) {
  const started = process.hrtime.bigint();
  await limiter.consume(`k${String(i % KEYS)}`, { limit: 10, windowMs: 60_000 });
  durations.push(Number(process.hrtime.bigint() - started));
}

durations.sort((a, b) => a - b);
const at = (p: number): number =>
  durations[Math.min(durations.length - 1, Math.floor(durations.length * p))] ?? 0;

console.log(
  JSON.stringify({
    p50: at(0.5),
    p99: at(0.99),
    p999: at(0.999),
    max: durations[durations.length - 1] ?? 0,
    size: limiter.size,
  }),
);
