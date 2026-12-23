#!/usr/bin/env node
/**
 * Проверяет публичную границу публикуемых пакетов.
 *
 * Запускать после `pnpm build`: каждый путь из exports должен существовать.
 * Пакет без библиотечного API (только bin) может экспортировать лишь
 * package.json; остальные обязаны иметь корневой вход в dist и package.json.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_DIRS = [
  join(ROOT, 'packages', 'backend'),
  join(ROOT, 'packages', 'frontend'),
  join(ROOT, 'packages', 'tools'),
];

const problems = [];
let checked = 0;
/** Ассеты (CSS) публикуются как есть: условия types/import к ним неприменимы. */
const ASSET_SUBPATH = /\.css$/u;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkTarget(packageName, label, target, packageDir) {
  if (typeof target !== 'string' || !target.startsWith('./')) {
    problems.push(`${packageName}: ${label} должен начинаться с "./"`);
    return;
  }

  const resolved = resolve(packageDir, target);
  const inside = relative(packageDir, resolved);

  if (inside === '' || inside.startsWith('..')) {
    problems.push(`${packageName}: ${label} выходит за границу пакета: ${target}`);
    return;
  }

  const allowed = target === './package.json' || target.startsWith('./dist/');
  if (!allowed) {
    problems.push(`${packageName}: ${label} должен вести в dist/ или package.json: ${target}`);
  }

  if (!existsSync(resolved)) {
    problems.push(`${packageName}: ${label} не найден: ${target} (сначала выполните pnpm build)`);
  }
}

function checkConditionMap(packageName, subpath, value, packageDir) {
  if (!isRecord(value)) {
    problems.push(`${packageName}: exports["${subpath}"] должен быть объектом условий`);
    return;
  }

  for (const condition of ['types', 'import']) {
    if (!(condition in value)) {
      problems.push(`${packageName}: exports["${subpath}"] без условия "${condition}"`);
      continue;
    }
    checkTarget(packageName, `exports["${subpath}"].${condition}`, value[condition], packageDir);
  }

  if ('default' in value) {
    checkTarget(packageName, `exports["${subpath}"].default`, value.default, packageDir);
  }

  if ('default' in value && value.default !== value.import) {
    problems.push(`${packageName}: exports["${subpath}"].default должен совпадать с import`);
  }
}

/** CSS-подпуть: существует, лежит внутри пакета, но не обязан быть в dist. */
function checkAssetTarget(packageName, label, target, packageDir) {
  if (typeof target !== 'string' || !target.startsWith('./')) {
    problems.push(`${packageName}: ${label} должен начинаться с "./"`);
    return;
  }

  const resolved = resolve(packageDir, target);
  const inside = relative(packageDir, resolved);

  if (inside === '' || inside.startsWith('..')) {
    problems.push(`${packageName}: ${label} выходит за границу пакета: ${target}`);
    return;
  }

  if (!existsSync(resolved)) {
    problems.push(`${packageName}: ${label} не найден: ${target} (сначала выполните pnpm build)`);
  }
}

function checkPackage(packageDir, manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.private === true) return;

  const name = typeof manifest.name === 'string' ? manifest.name : packageDir;
  const { exports } = manifest;

  if (!isRecord(exports)) {
    problems.push(`${name}: нет exports-карты публичного API`);
    return;
  }

  if (exports['./package.json'] !== './package.json') {
    problems.push(`${name}: exports должен явно разрешать "./package.json"`);
  }

  const hasRoot = '.' in exports;
  const needsRoot = typeof manifest.main === 'string' || typeof manifest.types === 'string';

  if (needsRoot && !hasRoot) {
    problems.push(`${name}: есть main/types, но нет exports["."]`);
  }
  if (!needsRoot && hasRoot) {
    problems.push(`${name}: exports["."] без main/types — неясен библиотечный вход`);
  }

  if (hasRoot) {
    const root = exports['.'];
    checkConditionMap(name, '.', root, packageDir);

    if (isRecord(root)) {
      if (typeof manifest.types === 'string' && root.types !== `./${manifest.types}`) {
        problems.push(`${name}: exports["."].types не совпадает с types в package.json`);
      }
      if (typeof manifest.main === 'string' && root.import !== `./${manifest.main}`) {
        problems.push(`${name}: exports["."].import не совпадает с main в package.json`);
      }
    }
  }

  for (const [subpath, value] of Object.entries(exports)) {
    if (subpath === '.' || subpath === './package.json') continue;
    if (typeof value === 'string' && ASSET_SUBPATH.test(subpath)) {
      checkAssetTarget(name, `exports["${subpath}"]`, value, packageDir);
      continue;
    }
    checkConditionMap(name, subpath, value, packageDir);
  }

  checked += 1;
}

for (const directory of PACKAGE_DIRS) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const packageDir = join(directory, entry.name);
    const manifestPath = join(packageDir, 'package.json');
    if (!existsSync(manifestPath)) continue;

    checkPackage(packageDir, manifestPath);
  }
}

if (problems.length > 0) {
  console.error(`package exports: найдено проблем — ${String(problems.length)}`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`package exports: ${String(checked)} пакетов — OK`);
}
