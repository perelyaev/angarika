import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';

/**
 * Чистая диагностика моста Fetch API: один сервер, каждый шаг — свой путь.
 * Клиент и все замеры в одном процессе, поэтому шум машины одинаков для всех.
 */

const PORT = 4777;
const CONNECTIONS = 100;
const DURATION = 3;
const RUNS = 3;

const STEPS: { step: number; title: string }[] = [
  { step: 1, title: 'только ServerResponse' },
  { step: 2, title: '+ Headers из входящих' },
  { step: 3, title: '+ new Request (с duplex)' },
  { step: 6, title: '+ new Request (без duplex)' },
  { step: 7, title: 'Request без init' },
  { step: 4, title: '+ Response + arrayBuffer' },
  { step: 5, title: '+ Response без чтения' },
  { step: 8, title: '+ Response через pipe' },
];

function serverEntry(): string {
  return fileURLToPath(new URL('./servers/adapter.ts', import.meta.url));
}

async function waitReady(url: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1_000) });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Сервер не поднялся');
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function main(): Promise<void> {
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', serverEntry()], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  try {
    await waitReady(`http://127.0.0.1:${String(PORT)}/s1`);

    for (const { step, title } of STEPS) {
      const url = `http://127.0.0.1:${String(PORT)}/s${String(step)}`;
      const samples: number[] = [];

      // Прогрев.
      await autocannon({ url, connections: CONNECTIONS, duration: 1, pipelining: 1 });

      for (let run = 0; run < RUNS; run += 1) {
        const result = await autocannon({
          url,
          connections: CONNECTIONS,
          duration: DURATION,
          pipelining: 1,
        });
        samples.push(result.requests.average);
      }

      console.log(
        `шаг ${String(step)}  ${title.padEnd(30)} ${String(Math.round(median(samples))).padStart(7)} rps`,
      );
    }
  } finally {
    child.kill();
    await once(child, 'exit').catch(() => undefined);
  }
}

await main();
