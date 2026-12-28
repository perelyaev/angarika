import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import autocannon from 'autocannon';

const execFileAsync = promisify(execFile);

interface Scenario {
  key: string;
  title: string;
  method: 'GET' | 'POST';
  path: string;
  middleware?: boolean;
  body?: string;
  /** Сценарий актуален только для перечисленных фреймворков. */
  onlyFor?: string[];
}

interface Framework {
  key: string;
  title: string;
  file: string;
}

interface Sample {
  rps: number;
  p50: number;
  p99: number;
  errors: number;
}

const SCENARIOS: Scenario[] = [
  { key: 'hello', title: 'GET / (text)', method: 'GET', path: '/' },
  { key: 'json', title: 'GET /json', method: 'GET', path: '/json' },
  { key: 'params', title: 'GET /users/:id', method: 'GET', path: '/users/42' },
  { key: 'deep', title: 'GET /route50 (100 роутов)', method: 'GET', path: '/route50' },
  {
    key: 'middleware',
    title: 'middleware ×3 → /json',
    method: 'GET',
    path: '/json',
    middleware: true,
  },
  {
    key: 'post',
    title: 'POST /echo (JSON)',
    method: 'POST',
    path: '/echo',
    body: JSON.stringify({ text: 'привет' }),
  },
  {
    key: 'validated',
    title: 'POST /validated (Zod)',
    method: 'POST',
    path: '/validated',
    body: JSON.stringify({ text: 'привет' }),
    // Схемы есть только у наших серверов: у конкурентов этого маршрута нет.
    onlyFor: ['angarika', 'fast'],
  },
  { key: 'notFound', title: 'GET /missing (404)', method: 'GET', path: '/missing' },
];

const FRAMEWORKS: Framework[] = [
  { key: 'angarika', title: 'Angarika', file: 'angarika.ts' },
  { key: 'rich', title: 'Angarika (rich Request)', file: 'rich.ts' },
  { key: 'fast', title: 'Angarika (лёгкий request)', file: 'fast.ts' },
  { key: 'adapter', title: 'адаптер без ядра', file: 'adapter.ts' },
  { key: 'hono', title: 'Hono', file: 'hono.ts' },
  { key: 'fastify', title: 'Fastify', file: 'fastify.ts' },
  { key: 'express', title: 'Express', file: 'express.ts' },
  { key: 'bare', title: 'bare node:http', file: 'bare.ts' },
];

const CONNECTIONS = Number(process.env.CONNECTIONS ?? 100);
const DURATION = Number(process.env.DURATION ?? 5);
const WARMUP = Number(process.env.WARMUP ?? 3);
const RUNS = Number(process.env.RUNS ?? 3);

let portCursor = 4300;

function round(value: number): number {
  return Math.round(value);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function serverEntry(file: string): string {
  return fileURLToPath(new URL(`./servers/${file}`, import.meta.url));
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
  throw new Error(`Сервер не поднялся за 30 секунд: ${url}`);
}

async function startServer(file: string, port: number, middleware: boolean): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', serverEntry(file)], {
    env: { ...process.env, PORT: String(port), MIDDLEWARE: middleware ? '1' : '0' },
    // stderr оставляем себе: при падении сервера его ошибка нужна в выводе.
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  // На сервере клиент и сервер должны жить на разных ядрах, иначе меряем
  // конкуренцию за CPU, а не фреймворк. Клиент при этом запускается через
  // `taskset -c 1`, а сервер переносим на ядро из SERVER_CPUS.
  const cpus = process.env.SERVER_CPUS;
  if (cpus !== undefined && child.pid !== undefined) {
    if (process.platform !== 'linux') {
      console.warn(
        'SERVER_CPUS задан, но taskset доступен только на Linux — affinity не применена',
      );
    } else {
      await execFileAsync('taskset', ['-p', '-c', cpus, String(child.pid)]).catch(
        (error: unknown) => {
          console.warn(
            `taskset не применил affinity: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
    }
  }

  try {
    await waitReady(`http://127.0.0.1:${String(port)}/`);
  } catch (error) {
    child.kill();
    throw new Error(`Сервер ${file} не поднялся`, { cause: error });
  }

  return child;
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  child.kill();

  const exited = await Promise.race([
    once(child, 'exit').then(() => true),
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, 3000);
      timer.unref();
    }),
  ]);

  // На Windows SIGTERM не всегда добивает процесс — тогда taskkill по дереву.
  if (!exited && child.pid !== undefined) {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
    await once(killer, 'exit').catch(() => undefined);
    await once(child, 'exit').catch(() => undefined);
    child.kill('SIGKILL');
  }
}

async function measure(port: number, scenario: Scenario): Promise<Sample> {
  const url = `http://127.0.0.1:${String(port)}${scenario.path}`;
  const request = {
    url,
    method: scenario.method,
    connections: CONNECTIONS,
    pipelining: 1,
    ...(scenario.body !== undefined
      ? { body: scenario.body, headers: { 'content-type': 'application/json' } }
      : {}),
  } as const;

  // Прогрев отдельным прогоном, результат выбрасываем: разогревает JIT и пул
  // соединений. В API autocannon опция warmup есть, но типы её до сих пор не знают.
  if (WARMUP > 0) {
    await autocannon({ ...request, duration: WARMUP });
  }

  const samples: Sample[] = [];

  for (let run = 0; run < RUNS; run += 1) {
    const result = await autocannon({ ...request, duration: DURATION });

    samples.push({
      rps: result.requests.average,
      p50: result.latency.p50,
      p99: result.latency.p99,
      errors: result.errors,
    });
  }

  return {
    rps: median(samples.map((sample) => sample.rps)),
    p50: median(samples.map((sample) => sample.p50)),
    p99: median(samples.map((sample) => sample.p99)),
    errors: samples.reduce((sum, sample) => sum + sample.errors, 0),
  };
}

function formatCell(sample: Sample | undefined): string {
  if (!sample) return '—';
  return `${String(round(sample.rps))} (p50 ${sample.p50.toFixed(1)} / p99 ${sample.p99.toFixed(1)} мс)`;
}

async function main(): Promise<void> {
  // Фильтры для быстрых итераций: SCENARIOS=hello,json FRAMEWORKS=angarika,bare
  const scenarioFilter = process.env.SCENARIOS?.split(',');
  const frameworkFilter = process.env.FRAMEWORKS?.split(',');

  const scenarios = SCENARIOS.filter(
    (scenario) => scenarioFilter === undefined || scenarioFilter.includes(scenario.key),
  );
  const frameworks = FRAMEWORKS.filter(
    (framework) => frameworkFilter === undefined || frameworkFilter.includes(framework.key),
  );

  const results = new Map<string, Map<string, Sample>>();

  for (const framework of frameworks) {
    results.set(framework.key, new Map<string, Sample>());
  }

  // Сценарий — снаружи: фреймворки для одного и того же запроса меряются
  // подряд, в одинаковых условиях. Плюс ротация порядка, чтобы первый
  // в списке не оказывался всегда в самой «свежей» машине.
  for (const [scenarioIndex, scenario] of scenarios.entries()) {
    for (let offset = 0; offset < frameworks.length; offset += 1) {
      const framework = frameworks[(scenarioIndex + offset) % frameworks.length];

      if (scenario.onlyFor !== undefined && !scenario.onlyFor.includes(framework.key)) {
        continue;
      }

      const port = portCursor;
      portCursor += 1;

      const child = await startServer(framework.file, port, scenario.middleware === true);

      try {
        const sample = await measure(port, scenario);
        results.get(framework.key)?.set(scenario.key, sample);
        console.log(`${framework.title} / ${scenario.title}: ${formatCell(sample)}`);
      } finally {
        await stopServer(child);
      }
    }
  }

  const header = ['Сценарий', ...frameworks.map((framework) => framework.title)];
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`];

  for (const scenario of scenarios) {
    const cells = [scenario.title];

    for (const framework of frameworks) {
      cells.push(formatCell(results.get(framework.key)?.get(scenario.key)));
    }

    lines.push(`| ${cells.join(' | ')} |`);
  }

  console.log('\n');
  console.log(lines.join('\n'));

  await writeFile(
    fileURLToPath(new URL('../results.json', import.meta.url)),
    JSON.stringify(Object.fromEntries(results), null, 2),
    'utf8',
  );
}

await main();
