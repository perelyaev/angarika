#!/usr/bin/env node
/**
 * Golden-снапшот публичного API публикуемых пакетов.
 *
 * Для каждого exports-подпути импортируется реальный dist-вход и
 * снимается отсортированный список runtime-экспортов. Новый экспорт или
 * удаление старого валят проверку: изменение должно быть осознанным и
 * additive в 1.x. Пакеты только с bin фиксируются как исключение.
 *
 *   node scripts/check-public-api.mjs           # сравнить с golden
 *   node scripts/check-public-api.mjs --update  # перезаписать golden
 *
 * Запускать после `pnpm build`.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'scripts', 'public-api.golden.json');
const PACKAGE_DIRS = [
  join(ROOT, 'packages', 'backend'),
  join(ROOT, 'packages', 'frontend'),
  join(ROOT, 'packages', 'tools'),
];

const update = process.argv.includes('--update');

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function manifestOf(packageDir) {
  const path = join(packageDir, 'package.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function publishedPackages() {
  const packages = [];

  for (const directory of PACKAGE_DIRS) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packageDir = join(directory, entry.name);
      const manifest = manifestOf(packageDir);
      if (manifest === null || manifest.private === true) continue;
      packages.push({ packageDir, manifest });
    }
  }

  return packages;
}

function importTarget(subpath, value) {
  if (!isRecord(value)) return null;
  const target = typeof value.import === 'string' ? value.import : value.default;
  return typeof target === 'string' ? target : null;
}

/** bin-only пакет: экспортируется только package.json и есть bin. */
function isBinOnly(manifest) {
  const exports = manifest.exports;
  if (!isRecord(exports)) return false;
  const subpaths = Object.keys(exports).filter((key) => key !== './package.json');
  return subpaths.length === 0 && isRecord(manifest.bin);
}

async function snapshot() {
  const result = {};
  const problems = [];

  for (const { packageDir, manifest } of publishedPackages()) {
    const name = manifest.name;

    if (isBinOnly(manifest)) {
      result[name] = { binOnly: true };
      continue;
    }

    if (!isRecord(manifest.exports) || !('.' in manifest.exports)) {
      problems.push(`${name}: нет библиотечного exports["."] и это не bin-only пакет`);
      continue;
    }

    const entryPoints = {};
    for (const [subpath, value] of Object.entries(manifest.exports)) {
      if (subpath === './package.json') continue;
      const target = importTarget(subpath, value);
      if (target === null) {
        problems.push(`${name}: exports["${subpath}"] без import/default`);
        continue;
      }
      const resolved = resolve(packageDir, target);
      if (!existsSync(resolved)) {
        problems.push(`${name}: exports["${subpath}"] не собран: ${target}`);
        continue;
      }
      try {
        const module = await import(pathToFileURL(resolved).href);
        entryPoints[subpath] = Object.keys(module).sort();
      } catch (error) {
        // Контракт-сьюты импортируют vitest и падают вне тест-раннера.
        // Их публичный API снимается статически из .d.ts.
        const names = isVitestRuntimeError(error) ? staticExports(resolved) : null;
        if (names === null || names.length === 0) {
          problems.push(
            `${name}: exports["${subpath}"] падает при импорте: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          continue;
        }
        entryPoints[subpath] = names;
      }
    }

    result[name] = entryPoints;
  }

  return { result, problems };
}

function isVitestRuntimeError(error) {
  return (
    error instanceof Error && error.message.includes('Vitest failed to access its internal state')
  );
}

/**
 * Имена экспортов из .d.ts: `export declare ...` и `export { ... }`.
 * Нужен только для входов, которые нельзя импортировать без тест-раннера.
 */
function staticExports(resolved) {
  const declaration = resolved.replace(/\.js$/u, '.d.ts');
  const path = existsSync(declaration) ? declaration : resolved;
  if (!path.endsWith('.d.ts')) return null;

  const source = readFileSync(path, 'utf8');
  const names = new Set();

  for (const match of source.matchAll(
    /export\s+declare\s+(?:const|function|class|enum|namespace|let|var)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    if (match[1] !== undefined) names.add(match[1]);
  }

  for (const match of source.matchAll(/export\s*\{([^}]*)\}/gu)) {
    for (const part of (match[1] ?? '').split(',')) {
      const item = part.trim().replace(/^type\s+/u, '');
      if (item === '') continue;
      const alias = item.split(/\s+as\s+/u)[1] ?? item;
      if (/^[A-Za-z_$][\w$]*$/u.test(alias)) names.add(alias);
    }
  }

  return [...names].sort();
}

function diff(golden, current) {
  const changes = [];
  const names = new Set([...Object.keys(golden), ...Object.keys(current)]);

  for (const name of [...names].sort()) {
    const before = golden[name];
    const after = current[name];
    if (before === undefined) {
      changes.push(`+ пакет ${name}`);
      continue;
    }
    if (after === undefined) {
      changes.push(`- пакет ${name}`);
      continue;
    }
    if (before.binOnly === true || after.binOnly === true) {
      if (Boolean(before.binOnly) !== Boolean(after.binOnly)) {
        changes.push(`~ ${name}: binOnly ${String(before.binOnly)} → ${String(after.binOnly)}`);
      }
      continue;
    }

    const subpaths = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const subpath of [...subpaths].sort()) {
      const oldExports = before[subpath];
      const newExports = after[subpath];
      if (oldExports === undefined) {
        changes.push(`+ ${name} "${subpath}"`);
        continue;
      }
      if (newExports === undefined) {
        changes.push(`- ${name} "${subpath}"`);
        continue;
      }
      const oldSet = new Set(oldExports);
      const newSet = new Set(newExports);
      for (const item of newExports) {
        if (!oldSet.has(item)) changes.push(`+ ${name} "${subpath}" → ${item}`);
      }
      for (const item of oldExports) {
        if (!newSet.has(item)) changes.push(`- ${name} "${subpath}" → ${item}`);
      }
    }
  }

  return changes;
}

const { result, problems } = await snapshot();

if (problems.length > 0) {
  console.error(`public API: найдено проблем — ${String(problems.length)}`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else if (update) {
  writeFileSync(GOLDEN, `${JSON.stringify(result, null, 2)}\n`);
  const packages = Object.keys(result).length;
  console.log(
    `public API: golden обновлён — ${String(packages)} пакетов → ${relative(ROOT, GOLDEN)}`,
  );
} else if (!existsSync(GOLDEN)) {
  console.error(`public API: нет golden ${relative(ROOT, GOLDEN)}; выполните --update`);
  process.exitCode = 1;
} else {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  const changes = diff(golden, result);

  if (changes.length > 0) {
    console.error(`public API: публичный API изменился — ${String(changes.length)} строк:`);
    for (const change of changes) console.error(`- ${change}`);
    console.error(
      'Если изменение осознанное и additive в 1.x: node scripts/check-public-api.mjs --update',
    );
    process.exitCode = 1;
  } else {
    console.log(`public API: ${String(Object.keys(result).length)} пакетов — OK`);
  }
}
