#!/usr/bin/env node
/**
 * Автономный smoke упакованных tarball'ов (после pnpm build).
 *
 * Каждый сценарий — настоящий `pnpm add` локальных tarball'ов в пустой
 * проект: проверяются объявленные dependencies/peers и резолв импортов, а не
 * ручная распаковка. Auto-install peers выключен, чтобы отсутствие core
 * доказывалось отсутствием пакета, а не сетью.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const tempRoot = mkdtempSync(join(tmpdir(), 'angarika-tarball-smoke-'));
const tarballs = new Map();

function runPnpm(args, cwd = ROOT) {
  if (process.platform === 'win32') {
    // .cmd нельзя запускать напрямую без shell (CVE-2024-27980); cmd.exe
    // избегает DEP0190 от shell:true с массивом args.
    const line = ['pnpm', ...args]
      .map((argument) =>
        /[ \t"]/u.test(argument) ? `"${argument.replaceAll('"', '\\"')}"` : argument,
      )
      .join(' ');
    execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], {
      cwd,
      stdio: process.env.ANGARIKA_SMOKE_DEBUG === '1' ? 'inherit' : 'ignore',
    });
    return;
  }
  execFileSync(PNPM, args, {
    cwd,
    stdio: process.env.ANGARIKA_SMOKE_DEBUG === '1' ? 'inherit' : 'ignore',
  });
}

function pack(name) {
  const cached = tarballs.get(name);
  if (cached !== undefined) return cached;

  const destination = join(tempRoot, 'packed', name.replace('@angarika/', '').replace('/', '-'));
  mkdirSync(destination, { recursive: true });
  runPnpm(['--filter', name, 'pack', '--pack-destination', destination]);
  const files = readdirSync(destination).filter((entry) => entry.endsWith('.tgz'));
  if (files.length !== 1) throw new Error(`tarball smoke: ${name}: ожидался один .tgz`);
  const path = join(destination, files[0]);
  tarballs.set(name, path);
  return path;
}

/**
 * `targets` — пакеты, которые сценарий импортирует напрямую: только они
 * попадают в dependencies корня. Остальные `names` остаются в overrides:
 * так pnpm не «достраивает» резолв забытой зависимости через hoisting.
 */
function install(scenario, targets, names = targets) {
  const directory = join(tempRoot, 'scenarios', scenario);
  mkdirSync(directory, { recursive: true });
  const tarballs = names.map((name) => ({
    name,
    path: pack(name).replaceAll('\\', '/'),
  }));
  const dependencies = Object.fromEntries(
    tarballs
      .filter(({ name }) => targets.includes(name))
      .map(({ name, path }) => [name, `file:${path}`]),
  );
  writeFileSync(
    join(directory, 'package.json'),
    `${JSON.stringify(
      {
        name: `angarika-smoke-${scenario.replace(/[^a-z0-9-]/gu, '-')}`,
        private: true,
        version: '0.0.0',
        type: 'module',
        dependencies,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const overrides = tarballs.map(({ name, path }) => `  '${name}': 'file:${path}'`).join('\n');
  writeFileSync(
    join(directory, 'pnpm-workspace.yaml'),
    `packages:\n  - '.'\noverrides:\n${overrides}\n`,
    'utf8',
  );
  runPnpm(
    ['install', '--ignore-scripts', '--config.auto-install-peers=false', '--config.hoist=false'],
    directory,
  );
  return directory;
}

function smoke(scenario, code, targets, names = targets) {
  const directory = install(scenario, targets, names);
  const script = join(directory, 'smoke.mjs');
  writeFileSync(script, code, 'utf8');
  execFileSync(process.execPath, [script], {
    cwd: directory,
    stdio: 'pipe',
    encoding: 'utf8',
  });
  console.log(`tarball smoke: ${scenario} — OK`);
  return directory;
}

const waitFor = `
async function waitFor(check, label) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timeout: ' + label);
}
`;

try {
  smoke(
    'queue-alone',
    `
import { existsSync } from 'node:fs';
import {
  MigrationRunner,
  createMemoryQueue,
  createMemoryStorage,
} from '@angarika/db';
${waitFor}
if (existsSync('node_modules/@angarika/core')) throw new Error('db root installed core');
const storage = createMemoryStorage();
await storage.set('smoke', { ok: true }, { ttlMs: 10_000 });
if ((await storage.get('smoke'))?.ok !== true) throw new Error('storage failed');
const queue = createMemoryQueue();
const seen = [];
const consumer = await queue.openConsumer((task) => { seen.push(task.name); });
await queue.enqueue('smoke', { ok: true });
await waitFor(() => seen.length === 1, 'queue consumer');
await consumer.stop();
await consumer.stop();
await queue.close();
if (seen[0] !== 'smoke') throw new Error('queue-alone: handle did not receive task');
if (typeof MigrationRunner !== 'function') throw new Error('MigrationRunner missing');
`,
    ['@angarika/db'],
  );

  smoke(
    'sqlite',
    `
import { existsSync } from 'node:fs';
import {
  createMigrationStore,
  createQueue,
  createStorage,
} from '@angarika/sqlite';
${waitFor}
if (existsSync('node_modules/@angarika/core')) throw new Error('sqlite installed core');
const storage = createStorage({ path: ':memory:' });
await storage.set('smoke', { ok: true }, { ttlMs: 10_000 });
if ((await storage.get('smoke'))?.ok !== true) throw new Error('sqlite: storage failed');
const store = createMigrationStore({ path: ':memory:' });
if (typeof store.setup !== 'function') throw new Error('sqlite: migration store missing');
await store.setup();
const queue = createQueue({ filename: 'queue.sqlite', pollIntervalMs: 10 });
const seen = [];
const consumer = await queue.openConsumer(async (task) => { seen.push(task.name); });
await queue.enqueue('sqlite-smoke', { ok: true });
await waitFor(() => seen.length === 1, 'sqlite queue consumer');
await consumer.stop();
await queue.close();
if (seen[0] !== 'sqlite-smoke') throw new Error('sqlite: queue consumer failed');
`,
    ['@angarika/sqlite'],
    ['@angarika/sqlite', '@angarika/db'],
  );

  smoke(
    'db-feature-without-core',
    `
let failed = false;
try {
  await import('@angarika/db/feature');
} catch (error) {
  failed = error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes('@angarika/core');
}
if (!failed) throw new Error('db/feature must require @angarika/core');
`,
    ['@angarika/db'],
  );

  smoke(
    'db-feature-with-core',
    `
import { createQueueWorkerFeature } from '@angarika/db/feature';
if (typeof createQueueWorkerFeature !== 'function') throw new Error('db/feature missing');
const feature = createQueueWorkerFeature();
if (feature?.name !== 'queue-worker') throw new Error('db/feature invalid definition');
`,
    ['@angarika/db', '@angarika/core'],
  );

  smoke(
    'hub',
    `
import { createHub } from '@angarika/hub';
const memory = new Map();
const storage = {
  async get(key) {
    return memory.get(key);
  },
  async set(key, value) {
    memory.set(key, value);
  },
  async delete(key) {
    return memory.delete(key);
  },
  async has(key) {
    return memory.has(key);
  },
  async keys() {
    return [...memory.keys()];
  },
  async clear() {
    memory.clear();
  },
};
const hub = createHub({ storage });
if (typeof hub.broadcast !== 'function') throw new Error('hub: broadcast missing');
`,
    ['@angarika/hub'],
    ['@angarika/hub', '@angarika/db'],
  );

  smoke(
    'auth',
    `
import { createJwtAuth } from '@angarika/auth';
if (typeof createJwtAuth !== 'function') throw new Error('auth: createJwtAuth missing');
`,
    ['@angarika/auth'],
  );

  smoke(
    'mail',
    `
import { SmtpMail, createSmtpMail } from '@angarika/mail';
if (typeof SmtpMail !== 'function') throw new Error('mail: SmtpMail missing');
if (typeof createSmtpMail !== 'function') throw new Error('mail: createSmtpMail missing');
`,
    ['@angarika/mail'],
  );

  smoke(
    'cli-help',
    `
import { execFileSync } from 'node:child_process';
const output = execFileSync(
  process.execPath,
  ['node_modules/@angarika/cli/dist/bin.js', 'help'],
  { encoding: 'utf8' },
);
if (!output.includes('angarika')) throw new Error('cli: help output missing');
if (!output.includes('add pwa')) throw new Error('cli: add pwa command missing from help');
`,
    ['@angarika/cli'],
    ['@angarika/cli', '@angarika/core', '@angarika/pwa', '@angarika/ui', 'create-angarika'],
  );

  smoke(
    'ui-recipe',
    `
import { uiFiles } from '@angarika/ui/cli';
const files = uiFiles();
const names = Object.keys(files);
if (names.length !== 18) throw new Error('ui: ожидалось 18 файлов, получено ' + names.length);
for (const name of names) {
  if (!name.startsWith('web/src/components/ui/')) throw new Error('ui: чужой путь ' + name);
}
const css = files['web/src/components/ui/ui.css'];
if (typeof css !== 'string' || !css.includes('--ui-primary')) {
  throw new Error('ui: ui.css не попал в tarball');
}
const button = files['web/src/components/ui/button.tsx'];
if (typeof button !== 'string' || !button.includes("import './ui.css';")) {
  throw new Error('ui: копия компонента без импорта ui.css');
}
`,
    ['@angarika/ui'],
  );

  // testing не импортируется без vitest: проверяем только упакованный
  // манифест, что он свободен от @angarika/core.
  const testingDirectory = install('testing-manifest', ['@angarika/testing']);
  const manifest = JSON.parse(
    readFileSync(
      join(testingDirectory, 'node_modules', '@angarika', 'testing', 'package.json'),
      'utf8',
    ),
  );
  if (manifest.dependencies?.['@angarika/core'] !== undefined) {
    throw new Error('@angarika/testing tarball всё ещё зависит от @angarika/core');
  }
  console.log('tarball smoke: testing-manifest — OK');
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}

console.log('tarball smoke: all scenarios — OK');
