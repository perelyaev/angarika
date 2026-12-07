import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, realpath, stat } from 'node:fs/promises';
import { createApp } from '@angarika/backend-core';
import { serveStatic } from '@angarika/backend-static';

const directory = await mkdtemp(join(tmpdir(), 'angarika-static-small-'));
const app = createApp().get('/assets/*', serveStatic({ root: directory }));

function p50(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

for (const sizeKb of [10, 20, 40]) {
  const file = join(directory, `blob-${String(sizeKb)}.bin`);
  await writeFile(file, Buffer.alloc(sizeKb * 1024, 7));

  for (let i = 0; i < 100; i += 1) {
    await (
      await app.fetch(new Request(`http://localhost/assets/blob-${String(sizeKb)}.bin`))
    ).arrayBuffer();
  }

  const full: number[] = [];
  for (let i = 0; i < 300; i += 1) {
    const started = performance.now();
    const response = await app.fetch(
      new Request(`http://localhost/assets/blob-${String(sizeKb)}.bin`),
    );
    await response.arrayBuffer();
    full.push(performance.now() - started);
  }

  for (let i = 0; i < 1000; i += 1) {
    await realpath(file);
    await stat(file);
  }

  const syscalls: number[] = [];
  for (let i = 0; i < 20_000; i += 1) {
    const started = performance.now();
    await realpath(file);
    await stat(file);
    syscalls.push(performance.now() - started);
  }

  const fullUs = p50(full) * 1000;
  const syscallUs = p50(syscalls) * 1000;
  console.log(
    `${String(sizeKb)} KiB: full p50 ${fullUs.toFixed(3)} µs, syscall p50 ${syscallUs.toFixed(3)} µs, share ${((syscallUs / fullUs) * 100).toFixed(1)}%`,
  );

  if (sizeKb === 10) {
    const component = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
      for (let i = 0; i < 1000; i += 1) await fn();
      const values: number[] = [];
      for (let i = 0; i < 20_000; i += 1) {
        const started = performance.now();
        await fn();
        values.push(performance.now() - started);
      }
      console.log(`${label}: ${(p50(values) * 1000).toFixed(3)} µs`);
    };

    await component('realpath', () => realpath(file));
    await component('stat', () => stat(file));
    await component('open+close', async () => {
      const handle = await open(file, 'r');
      await handle.close();
    });
    await component('stat+open+close', async () => {
      await stat(file);
      const handle = await open(file, 'r');
      await handle.close();
    });
    await component('open+fstat+close', async () => {
      const handle = await open(file, 'r');
      await handle.stat();
      await handle.close();
    });
  }
}

await rm(directory, { recursive: true, force: true });
