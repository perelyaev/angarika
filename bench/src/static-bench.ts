import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { createApp } from '@angarika/backend-core';
import { serveStatic } from '@angarika/backend-static';

/**
 * Статика ~1 МБ: полный ответ и отдельно syscall-путь locate (realpath+stat).
 * Нужен, чтобы понять, есть ли смысл в open+fstat/LRU до порога 5%.
 */

const directory = await mkdtemp(join(tmpdir(), 'angarika-static-bench-'));
const file = join(directory, 'blob.bin');
await writeFile(file, Buffer.alloc(1024 * 1024, 7));

const app = createApp().get('/assets/*', serveStatic({ root: directory }));

function percentile(sorted: number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

const FULL_ITERATIONS = 200;
const SYSCALL_ITERATIONS = 20_000;

for (let i = 0; i < 20; i += 1) {
  await (await app.fetch(new Request('http://localhost/assets/blob.bin'))).arrayBuffer();
}

const full: number[] = [];

for (let i = 0; i < FULL_ITERATIONS; i += 1) {
  const started = performance.now();
  const response = await app.fetch(new Request('http://localhost/assets/blob.bin'));
  await response.arrayBuffer();
  full.push(performance.now() - started);
}

for (let i = 0; i < 1000; i += 1) {
  await realpath(file);
  await stat(file);
}

const syscalls: number[] = [];

for (let i = 0; i < SYSCALL_ITERATIONS; i += 1) {
  const started = performance.now();
  await realpath(file);
  await stat(file);
  syscalls.push(performance.now() - started);
}

full.sort((a, b) => a - b);
syscalls.sort((a, b) => a - b);

console.log(`full 1 MiB: p50 ${(percentile(full, 0.5) * 1000).toFixed(3)} µs`);
console.log(`realpath+stat: p50 ${(percentile(syscalls, 0.5) * 1000).toFixed(3)} µs`);

await rm(directory, { recursive: true, force: true });
