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
    [
      '@angarika/cli',
      '@angarika/approuter',
      '@angarika/core',
      '@angarika/pwa',
      '@angarika/ui',
      'create-angarika',
    ],
  );

  smoke(
    'ui-recipe',
    `
import { uiFiles } from '@angarika/ui/cli';
const files = uiFiles();
const names = Object.keys(files);
if (names.length < 18) throw new Error('ui: ожидалось минимум 18 файлов, получено ' + names.length);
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

  smoke(
    'postgres-import',
    `
import { createPostgresStorage, createPostgresMigrationStore, createPostgresQueue, PostgresStorage } from '@angarika/postgres';
if (typeof createPostgresStorage !== 'function') throw new Error('postgres: нет createPostgresStorage');
if (typeof PostgresStorage !== 'function') throw new Error('postgres: нет PostgresStorage');
if (typeof createPostgresMigrationStore !== 'function') throw new Error('postgres: нет createPostgresMigrationStore');
if (typeof createPostgresQueue !== 'function') throw new Error('postgres: нет createPostgresQueue');
    `,
    ['@angarika/postgres'],
    ['@angarika/postgres', '@angarika/db'],
  );

  smoke(
    'redis-import',
    `
import { createRedisQueue, createRedisRateLimit, createRedisStorage, RedisQueue, RedisRateLimit, RedisStorage } from '@angarika/redis';
if (typeof createRedisRateLimit !== 'function') throw new Error('redis: нет createRedisRateLimit');
if (typeof RedisRateLimit !== 'function') throw new Error('redis: нет RedisRateLimit');
if (typeof createRedisQueue !== 'function') throw new Error('redis: нет createRedisQueue');
if (typeof RedisQueue !== 'function') throw new Error('redis: нет RedisQueue');
if (typeof createRedisStorage !== 'function') throw new Error('redis: нет createRedisStorage');
if (typeof RedisStorage !== 'function') throw new Error('redis: нет RedisStorage');
    `,
    ['@angarika/redis'],
    ['@angarika/redis', '@angarika/db'],
  );

  smoke(
    'settings-alone',
    `
import { existsSync } from 'node:fs';
import {
  SettingsConflictError,
  createMemorySettingsStore,
  createSettings,
  defineSettings,
} from '@angarika/settings';
if (existsSync('node_modules/@angarika/core')) throw new Error('settings installed core');
const stringSchema = {
  '~standard': {
    version: 1,
    vendor: 'smoke',
    validate(value) {
      return typeof value === 'string'
        ? { value }
        : { issues: [{ message: 'Ожидается строка' }] };
    },
  },
};
const settings = createSettings({
  definition: defineSettings({
    title: { schema: stringSchema, default: 'Angarika', label: 'Заголовок' },
  }),
  store: createMemorySettingsStore(),
});
if ((await settings.read()).version !== 0) throw new Error('settings: версия по умолчанию не 0');
const updated = await settings.update({ title: 'Новый' }, { expectedVersion: 0 });
if (updated.version !== 1 || (await settings.get('title')) !== 'Новый') {
  throw new Error('settings: обновление не сохранилось');
}
let conflict = false;
try {
  await settings.update({ title: 'Устаревшая' }, { expectedVersion: 0 });
} catch (error) {
  conflict = error instanceof SettingsConflictError;
}
if (!conflict) throw new Error('settings: нет конфликта версий');
`,
    ['@angarika/settings'],
  );

  smoke(
    'admin-contract-without-core',
    `
import { existsSync } from 'node:fs';
import {
  ADMIN_API_VERSION,
  AdminCommandError,
  defineAdminCommand,
  describeAdminCommand,
} from '@angarika/admin';
if (existsSync('node_modules/@angarika/core')) throw new Error('admin root installed core');
if (ADMIN_API_VERSION !== 1) throw new Error('admin: неверная версия API');
const command = defineAdminCommand({
  id: 'smoke.ping',
  title: 'Проверка',
  mutates: false,
  run: () => ({ pong: true }),
});
if (describeAdminCommand(command).mutates !== false) throw new Error('admin: описание команды');
if (!(new AdminCommandError('conflict', 'занято') instanceof Error)) {
  throw new Error('admin: AdminCommandError не Error');
}
`,
    ['@angarika/admin'],
    ['@angarika/admin', '@angarika/settings'],
  );

  smoke(
    'admin-feature-with-core',
    `
import { createApp } from '@angarika/core';
import {
  createAdmin,
  createAdminFeature,
  hashAdminPassword,
  registerSettingsAdmin,
} from '@angarika/admin/feature';
import {
  createMemorySettingsStore,
  createSettings,
  defineSettings,
} from '@angarika/settings';
import { createSqliteAdminStorage } from '@angarika/sqlite';
const stringSchema = {
  '~standard': {
    version: 1,
    vendor: 'smoke',
    validate(value) {
      return typeof value === 'string' ? { value } : { issues: [{ message: 'Ожидается строка' }] };
    },
  },
};
const settings = createSettings({
  definition: defineSettings({ title: { schema: stringSchema, default: 'Angarika' } }),
  store: createMemorySettingsStore(),
});
const admin = createAdmin({
  passwordHash: await hashAdminPassword('tarball-smoke-password'),
  allowedOrigins: ['https://admin.example'],
  sqliteStorage: createSqliteAdminStorage,
  databasePath: ':memory:',
});
registerSettingsAdmin(admin, settings);
const app = createApp().mount(createAdminFeature(), { admin });
await app.start();
const response = await app.fetch(new Request('https://admin.example/api/session'));
const body = await response.json();
if (response.status !== 200 || body.ok !== true || body.data.authenticated !== false) {
  throw new Error('admin/feature: анонимная сессия не отвечает ожидаемым конвертом');
}
const manifest = await app.fetch(new Request('https://admin.example/api/manifest'));
if (manifest.status !== 401) throw new Error('admin/feature: манифест доступен без входа');
await app.stop();
admin.close();
`,
    ['@angarika/admin', '@angarika/core', '@angarika/settings', '@angarika/sqlite'],
    ['@angarika/admin', '@angarika/core', '@angarika/settings', '@angarika/sqlite'],
  );

  smoke(
    'console-with-admin',
    `
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '@angarika/core';
import { serveStatic } from '@angarika/node';
import { CONSOLE_ASSETS_DIR, CONSOLE_ASSET_FILES } from '@angarika/console';
import { createAdmin, createAdminFeature, hashAdminPassword } from '@angarika/admin/feature';
import { createSqliteAdminStorage } from '@angarika/sqlite';
for (const file of CONSOLE_ASSET_FILES) {
  if (!existsSync(join(CONSOLE_ASSETS_DIR, file))) throw new Error('console: нет ' + file);
}
const admin = createAdmin({
  passwordHash: await hashAdminPassword('tarball-console-password'),
  allowedOrigins: ['https://admin.example'],
  sqliteStorage: createSqliteAdminStorage,
  databasePath: ':memory:',
});
const app = createApp().mount(createAdminFeature(), { admin });
app.get('/*', serveStatic({ root: CONSOLE_ASSETS_DIR, spa: true }));
await app.start();
const root = await app.fetch(new Request('https://admin.example/'));
const html = await root.text();
if (root.status !== 200 || !html.includes('id="root"') || !html.includes('./app.js')) {
  throw new Error('console: index.html не отдан');
}
const js = await app.fetch(new Request('https://admin.example/app.js'));
if (js.status !== 200 || !(js.headers.get('content-type') ?? '').includes('javascript')) {
  throw new Error('console: app.js не отдан');
}
const css = await app.fetch(new Request('https://admin.example/app.css'));
if (css.status !== 200 || !(css.headers.get('content-type') ?? '').includes('text/css')) {
  throw new Error('console: app.css не отдан');
}
const api = await app.fetch(new Request('https://admin.example/api/manifest'));
const apiText = await api.text();
if (api.status !== 401 || !(api.headers.get('content-type') ?? '').includes('application/json')) {
  throw new Error('console: /api/manifest перехвачен SPA-fallback');
}
if (apiText.includes('id="root"')) throw new Error('console: API ответил HTML');
const session = await app.fetch(new Request('https://admin.example/api/session'));
const sessionBody = await session.json();
if (session.status !== 200 || sessionBody.ok !== true || sessionBody.data.authenticated !== false) {
  throw new Error('console: Admin API не отвечает рядом со статикой');
}
await app.stop();
admin.close();
`,
    [
      '@angarika/console',
      '@angarika/admin',
      '@angarika/core',
      '@angarika/node',
      '@angarika/sqlite',
    ],
  );

  smoke(
    'blocks-contract',
    `
import { existsSync } from 'node:fs';
import {
  createBlockRegistry,
  defineBlock,
  validatePageDocument,
} from '@angarika/blocks';
if (existsSync('node_modules/react')) throw new Error('blocks root installed react');
if (existsSync('node_modules/@angarika/core')) throw new Error('blocks installed core');
const block = defineBlock({
  type: 'section.test',
  title: 'Test',
  schema: {
    '~standard': {
      version: 1,
      vendor: 'smoke',
      validate(value) {
        return typeof value === 'object' &&
          value !== null &&
          typeof value.text === 'string'
          ? { value: { text: value.text.trim() } }
          : { issues: [{ path: ['text'], message: 'Ожидается текст' }] };
      },
    },
  },
  fields: [{ name: 'text', label: 'Текст', kind: 'text', required: true }],
});
const registry = createBlockRegistry([block]);
const result = await validatePageDocument(
  {
    contractVersion: 1,
    revision: 0,
    root: { id: 'root', type: 'section.test', props: { text: '  ok  ' } },
  },
  registry,
);
if (!result.ok) throw new Error('blocks: документ не прошёл проверку');
if (result.value.root.props.text !== 'ok') throw new Error('blocks: props не нормализованы');
const invalid = await validatePageDocument(
  { contractVersion: 1, revision: 0, root: { id: 'root', type: 'section.unknown', props: {} } },
  registry,
);
if (invalid.ok) throw new Error('blocks: неизвестный блок прошёл проверку');

// Клиентский рантайм не тянет React: остров гидратируется картой функций DOM.
const client = await import('@angarika/blocks/client');
if (typeof client.defineIslandHydrator !== 'function') {
  throw new Error('blocks/client: нет defineIslandHydrator');
}
if (typeof client.createIslandRuntime !== 'function') {
  throw new Error('blocks/client: нет createIslandRuntime');
}
if (existsSync('node_modules/react-dom')) throw new Error('blocks client installed react-dom');
`,
    ['@angarika/blocks'],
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
