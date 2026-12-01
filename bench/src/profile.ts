import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';

/**
 * Снимаем CPU-профиль сервера под нагрузкой и печатаем топ функций по self time.
 * Так видно, где реально горит время, вместо догадок по цифрам rps.
 */

const PORT = 4778;
const STEP = process.env.STEP ?? '3';
const DURATION = Number(process.env.DURATION ?? 20);

async function waitReady(url: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Сервер не поднялся');
}

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
}

interface Profile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

function formatNode(node: ProfileNode): string {
  const name = node.callFrame.functionName || '(anonymous)';
  const url = node.callFrame.url.split(/[\\/]/).slice(-2).join('/');
  return `${name} ${url}`;
}

async function main(): Promise<void> {
  const profileDir = await mkdtemp(join(tmpdir(), 'angarika-prof-'));

  const child = spawn(
    process.execPath,
    [
      '--cpu-prof',
      `--cpu-prof-dir=${profileDir}`,
      '--import',
      'tsx',
      fileURLToPath(new URL('./servers/adapter.ts', import.meta.url)),
    ],
    {
      env: { ...process.env, PORT: String(PORT), STEP },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );

  await waitReady(`http://127.0.0.1:${String(PORT)}/s${STEP}`);

  await autocannon({
    url: `http://127.0.0.1:${String(PORT)}/s${STEP}`,
    connections: 100,
    duration: DURATION,
    pipelining: 1,
  });

  await fetch(`http://127.0.0.1:${String(PORT)}/shutdown`).catch(() => undefined);
  await once(child, 'exit').catch(() => undefined);

  const { readdirSync } = await import('node:fs');
  const profileFile = readdirSync(profileDir).find((file) => file.endsWith('.cpuprofile'));

  if (profileFile === undefined) {
    throw new Error('Профиль не записался');
  }

  const profile = JSON.parse(await readFile(join(profileDir, profileFile), 'utf8')) as Profile;
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));

  const selfTime = new Map<number, number>();

  for (let i = 0; i < profile.samples.length; i += 1) {
    const id = profile.samples[i];
    selfTime.set(id, (selfTime.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
  }

  const rows = [...selfTime.entries()]
    .map(([id, micros]) => {
      const node = byId.get(id);
      return { name: node ? formatNode(node) : `#${String(id)}`, micros };
    })
    .sort((a, b) => b.micros - a.micros)
    .slice(0, 25);

  const total = [...selfTime.values()].reduce((sum, value) => sum + value, 0);

  console.log(`\nПрофиль шага ${STEP}, всего ${(total / 1000).toFixed(0)} мс CPU:\n`);
  for (const row of rows) {
    console.log(`${(row.micros / 1000).toFixed(1).padStart(8)} мс  ${row.name}`);
  }

  await rm(profileDir, { recursive: true, force: true });
}

await main();
