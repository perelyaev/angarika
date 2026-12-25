#!/usr/bin/env node
/**
 * Детерминированный pre-release review.
 *
 * Проверяет то, что не ловят обычные тесты: согласованность версий, свежесть
 * golden/API/llms, CHANGELOG, отсутствие file:-зависимостей и приватных
 * утечек, свободна ли версия в registry. Запускается из release.mjs и из
 * publish-workflow; также вручную: `pnpm review:release --version 3.5.0`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((argument) => argument.startsWith('--')));

function argument(name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const rootManifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = argument('--version') ?? rootManifest.version;
const allowDirty = flags.has('--allow-dirty');
const allowTag = flags.has('--allow-tag');
const allowPublished = flags.has('--allow-published');

const results = [];
const failures = [];

function check(name, action) {
  try {
    const detail = action();
    results.push({ name, ok: true, detail: detail ?? '' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, detail: message });
    failures.push(`${name}: ${message}`);
  }
}

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function node(script, scriptArgs = []) {
  const output = execFileSync(process.execPath, [join(ROOT, 'scripts', script), ...scriptArgs], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return output.trim().split('\n').at(-1) ?? '';
}

function packageDirs() {
  const root = join(ROOT, 'packages');
  const result = [];
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    const groupPath = join(root, group.name);
    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(groupPath, entry.name, 'package.json');
      if (existsSync(path)) result.push({ path, manifest: JSON.parse(readFileSync(path, 'utf8')) });
    }
  }
  return result;
}

function publishOrder() {
  const source = readFileSync(join(ROOT, 'scripts', 'release.mjs'), 'utf8');
  const block = /const PUBLISH_ORDER = \[([\s\S]*?)\];/u.exec(source)?.[1] ?? '';
  return [...block.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
}

const manifests = packageDirs();
const published = manifests.filter(({ manifest }) => manifest.private !== true);
const order = publishOrder();
const byName = new Map(published.map(({ manifest }) => [manifest.name, manifest]));

check('git: дерево чистое', () => {
  const dirty = git('status', '--porcelain');
  if (dirty !== '' && !allowDirty) throw new Error(`есть незакоммиченные изменения:\n${dirty}`);
  return dirty === '' ? 'clean' : 'dirty (разрешено)';
});

check('version: корень', () => {
  if (rootManifest.version !== version) {
    throw new Error(`package.json: ${rootManifest.version}, ожидалось ${version}`);
  }
});

check('version: все публикуемые пакеты', () => {
  const bad = published.filter(({ manifest }) => manifest.version !== version);
  if (bad.length > 0) {
    throw new Error(
      bad.map(({ manifest }) => `${manifest.name}@${manifest.version}`).join(', ') +
        ` (ожидалось ${version})`,
    );
  }
  return `${published.length} пакетов`;
});

check('version: VERSION ядра', () => {
  const source = readFileSync(join(ROOT, 'packages', 'backend', 'core', 'src', 'index.ts'), 'utf8');
  const match = /export const VERSION = '([^']+)';/u.exec(source);
  if (match?.[1] !== version) throw new Error(`core: ${match?.[1] ?? 'нет VERSION'}`);
});

check('version: peer-диапазоны', () => {
  const expected = `^${version}`;
  const bad = [];
  for (const { manifest } of published) {
    const peers = manifest.peerDependencies ?? {};
    for (const name of ['@angarika/core', '@angarika/settings']) {
      const range = peers[name];
      if (range !== undefined && range !== expected) bad.push(`${manifest.name}: ${name}@${range}`);
    }
  }
  if (bad.length > 0) throw new Error(bad.join(', '));
});

check('publish order', () => {
  const names = new Set(published.map(({ manifest }) => manifest.name));
  if (order.length !== names.size) {
    throw new Error(`в PUBLISH_ORDER ${order.length}, манифестов ${names.size}`);
  }
  const missing = [...names].filter((name) => !order.includes(name));
  if (missing.length > 0) throw new Error(`нет в PUBLISH_ORDER: ${missing.join(', ')}`);
  return `${order.length} пакетов`;
});

check('CHANGELOG', () => {
  const text = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const marker = `## [${version}]`;
  const start = text.indexOf(marker);
  if (start === -1) throw new Error(`нет секции ${marker}`);
  const next = text.indexOf('\n## [', start + marker.length);
  const body = text.slice(start + marker.length, next === -1 ? undefined : next).trim();
  if (body.length < 20) throw new Error(`секция ${marker} пустая`);
  return `${body.length} символов`;
});

check('golden: public API', () => node('check-public-api.mjs'));
check('golden: api-reference', () => node('api-reference.mjs'));
check('golden: llms.txt', () => node('llms-txt.mjs', ['--check']));
check('private leaks', () => node('check-private-leaks.mjs'));

check('file: зависимости', () => {
  const fields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const bad = [];
  for (const { manifest } of published) {
    for (const field of fields) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        if (typeof range === 'string' && range.startsWith('file:')) {
          bad.push(`${manifest.name}: ${name}=${range}`);
        }
      }
    }
  }
  if (bad.length > 0) throw new Error(bad.join(', '));
});

check('тег', () => {
  const tags = git('tag', '--list', `v${version}`);
  if (tags !== '' && !allowTag) throw new Error(`тег v${version} уже существует`);
  return tags === '' ? 'нет' : 'есть (разрешено)';
});

if (!allowPublished) {
  const statuses = await Promise.all(
    published.map(async ({ manifest }) => {
      const url = `https://registry.npmjs.org/${encodeURIComponent(manifest.name)}/${version}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      return { name: manifest.name, status: response.status };
    }),
  );
  const publishedAlready = statuses.filter(({ status }) => status === 200);
  const broken = statuses.filter(({ status }) => status !== 200 && status !== 404);
  if (publishedAlready.length > 0) {
    failures.push(
      `registry: уже опубликованы ${publishedAlready.map(({ name }) => name).join(', ')}`,
    );
    results.push({ name: 'registry: свободна', ok: false, detail: 'версия уже есть' });
  } else if (broken.length > 0) {
    failures.push(
      `registry: ошибки ${broken.map(({ name, status }) => `${name}=${status}`).join(', ')}`,
    );
    results.push({ name: 'registry: свободна', ok: false, detail: 'registry недоступен' });
  } else {
    results.push({ name: 'registry: свободна', ok: true, detail: `${statuses.length} пакетов` });
  }
} else {
  results.push({ name: 'registry: свободна', ok: true, detail: 'проверка пропущена' });
}

check('git: есть коммиты с прошлого тега', () => {
  const lastTag = git('describe', '--tags', '--abbrev=0', '--match', 'v*');
  const count = git('rev-list', '--count', `${lastTag}..HEAD`);
  return `${lastTag}..HEAD: ${count} коммитов`;
});

for (const { name, ok, detail } of results) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`);
}

if (failures.length > 0) {
  console.error(`\nrelease review: ${failures.length} проблем(ы)`);
  process.exitCode = 1;
} else {
  console.log(`\nrelease review: ok (${version})`);
}
