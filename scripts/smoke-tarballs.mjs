#!/usr/bin/env node
/**
 * Автономный smoke упакованных tarball'ов (после pnpm build).
 *
 * Сценарии намеренно распаковывают только нужные пакеты в node_modules
 * пустого каталога: отсутствие ядра/чужого адаптера доказывается самой
 * установкой, а не проверкой исходников.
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

function runPnpm(args) {
  if (process.platform === 'win32') {
    // .cmd нельзя запускать напрямую без shell (CVE-2024-27980); cmd.exe
    // избегает DEP0190 от shell:true с массивом args.
    const line = ['pnpm', ...args]
      .map((argument) =>
        /[ \t"]/u.test(argument) ? `"${argument.replaceAll('"', '\\"')}"` : argument,
      )
      .join(' ');
    execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], {
      cwd: ROOT,
      stdio: 'ignore',
    });
    return;
  }
  execFileSync(PNPM, args, { cwd: ROOT, stdio: 'ignore' });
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

function install(scenario, names) {
  const directory = join(tempRoot, 'scenarios', scenario);
  mkdirSync(directory, { recursive: true });
  for (const name of names) {
    const destination = join(directory, 'node_modules', ...name.split('/'));
    mkdirSync(destination, { recursive: true });
    execFileSync('tar', ['-xzf', pack(name), '-C', destination, '--strip-components=1'], {
      stdio: 'ignore',
    });
  }
  return directory;
}

function smoke(scenario, code, names) {
  const directory = install(scenario, names);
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
import { createMemoryQueue } from '@angarika/queue';
${waitFor}
const queue = createMemoryQueue();
const seen = [];
const consumer = await queue.openConsumer((task) => { seen.push(task.name); });
await queue.enqueue('smoke', { ok: true });
await waitFor(() => seen.length === 1, 'queue consumer');
await consumer.stop();
await consumer.stop();
await queue.close();
if (seen[0] !== 'smoke') throw new Error('queue-alone: handle did not receive task');
`,
    ['@angarika/queue'],
  );

  smoke(
    'queue-sqlite',
    `
import { createSqliteQueue } from '@angarika/queue-sqlite';
${waitFor}
const queue = createSqliteQueue({ filename: 'queue.sqlite', pollIntervalMs: 10 });
const seen = [];
const consumer = await queue.openConsumer(async (task) => { seen.push(task.name); });
await queue.enqueue('sqlite-smoke', { ok: true });
await waitFor(() => seen.length === 1, 'sqlite queue consumer');
await consumer.stop();
await queue.close();
if (seen[0] !== 'sqlite-smoke') throw new Error('queue-sqlite: consumer failed');
`,
    ['@angarika/queue-sqlite', '@angarika/queue', '@angarika/migrations'],
  );

  smoke(
    'billing-root',
    `
import { createBilling, createMemoryBillingStore } from '@angarika/billing';
const sqliteLoaded = (process.moduleLoadList ?? []).some((entry) =>
  entry.toLowerCase().includes('sqlite'),
);
if (sqliteLoaded) throw new Error('billing root loaded node:sqlite');
const store = createMemoryBillingStore();
const provider = {
  async createPayment(input) {
    return {
      paymentId: 'pay_smoke',
      status: 'pending',
      amount: input.amount,
      currency: input.currency,
      confirmationUrl: '/pay',
    };
  },
  async getPayment() {
    throw new Error('not used');
  },
  async handleWebhook() {
    return { kind: 'ignored', providerType: 'none', raw: null };
  },
};
const billing = createBilling({ store, provider, providerName: 'memory' });
const invoice = await billing.createInvoice({
  id: 'inv_smoke',
  customerId: 'c',
  currency: 'RUB',
  items: [{ description: 'x', quantity: 1, unitAmountMinor: 100 }],
});
if (invoice.status !== 'open') throw new Error('billing-root: invoice not created');
`,
    ['@angarika/billing', '@angarika/migrations'],
  );

  smoke(
    'payments-alone',
    `
import { createMemoryPaymentProvider, PaymentUnavailableError } from '@angarika/payments';
const provider = createMemoryPaymentProvider({ secret: 'payments-smoke-secret-123' });
const snapshot = await provider.createPayment({
  amount: 100,
  currency: 'RUB',
  description: 'smoke',
  returnUrl: '/',
  idempotencyKey: 'smoke-1',
});
if (snapshot.paymentId !== 'pay_1') throw new Error('payments-alone: provider failed');
try {
  const { requirePaymentProvider } = await import('@angarika/payments');
  requirePaymentProvider(undefined);
  throw new Error('payments-alone: expected unavailable provider');
} catch (error) {
  if (!(error instanceof PaymentUnavailableError)) throw error;
  if (error.status !== 503 || error.code !== 'payments_unavailable') {
    throw new Error('payments-alone: wrong unavailable error shape');
  }
}
`,
    ['@angarika/payments'],
  );

  // testing не импортируется без vitest, но его упакованный манифест
  // обязан быть свободен от @angarika/core.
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
