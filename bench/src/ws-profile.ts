import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Анализ CPU-профиля WS-эха: сколько сэмплов уходит в парсер фреймов ws
 * (receiver.js) и в отправку (sender.js) против всего процесса.
 *
 * node --cpu-prof кладёт .cpuprofile рядом; здесь читаем последний.
 */

interface ProfileNode {
  hitCount?: number;
  callFrame: { url?: string; functionName?: string };
}

interface Profile {
  nodes: ProfileNode[];
}

const directory = process.argv[2] ?? 'prof';
const files = readdirSync(directory)
  .filter((file) => file.endsWith('.cpuprofile'))
  .sort();

const latest = files.at(-1);
if (latest === undefined) {
  console.error('нет .cpuprofile в', directory);
  process.exit(1);
}

const profile = JSON.parse(readFileSync(join(directory, latest), 'utf8')) as Profile;

const byFunction = new Map<string, number>();
let total = 0;

for (const node of profile.nodes) {
  const hits = node.hitCount ?? 0;
  total += hits;
  if (hits === 0) continue;

  const url = node.callFrame.url ?? '';
  const fn = node.callFrame.functionName ?? '(anonymous)';
  const short = url
    .replace(/^.*node_modules\/\.pnpm\//u, '')
    .replace(/^.*\/(ws\/lib\/)/u, 'ws/lib/');
  const key = `${fn} @ ${short}`;

  byFunction.set(key, (byFunction.get(key) ?? 0) + hits);
}

const rows = [...byFunction.entries()].sort((a, b) => b[1] - a[1]);

console.log(`profile: ${latest}, samples: ${String(total)}`);
console.log('--- top ---');
for (const [key, hits] of rows.slice(0, 20)) {
  console.log(
    `${String(hits).padStart(6)}  ${((hits / total) * 100).toFixed(1).padStart(5)}%  ${key}`,
  );
}

function share(pattern: RegExp): number {
  let hits = 0;
  for (const node of profile.nodes) {
    if (pattern.test(node.callFrame.url ?? '')) hits += node.hitCount ?? 0;
  }
  return (hits / total) * 100;
}

console.log('--- ws ---');
console.log(`receiver (парсинг фреймов): ${share(/\/ws\/lib\/receiver\.js$/u).toFixed(1)}%`);
console.log(`sender (запись фреймов):    ${share(/\/ws\/lib\/sender\.js$/u).toFixed(1)}%`);
console.log(`websocket (обвязка):        ${share(/\/ws\/lib\/websocket\.js$/u).toFixed(1)}%`);
