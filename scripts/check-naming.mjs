#!/usr/bin/env node
/**
 * Проверяет ADR 0009: имена публичных пакетов, подпути exports и формат
 * публичных имён из golden.
 *
 * Запускать после build (как часть pnpm verify).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GROUPS = ['backend', 'frontend', 'tools'];
const PACKAGE_NAME = /^@angarika\/[a-z]+$/u;
const ALLOWED_SUBPATHS = new Set([
  '.',
  './feature',
  './testing',
  './cli',
  './build-pages',
  './react',
  './client',
  './rsc-client',
  './client-modules',
  './ui.css',
  './package.json',
]);
const EXPORT_NAME = /^(?:[A-Z][A-Za-z0-9]*|[a-z][A-Za-z0-9]*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)$/u;
const BANNED_SUFFIX = /(?:Impl|Manager|Helper)$/u;
const errors = [];
let packageCount = 0;
let entryCount = 0;
let exportCount = 0;

function packages() {
  const result = [];
  for (const group of GROUPS) {
    const groupDir = join(ROOT, 'packages', group);
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(groupDir, entry.name, 'package.json');
      if (!existsSync(path)) continue;
      result.push({ path, manifest: JSON.parse(readFileSync(path, 'utf8')) });
    }
  }
  return result;
}

for (const { manifest } of packages()) {
  const name = manifest.name;
  if (typeof name !== 'string') continue;
  packageCount += 1;

  if (name !== 'create-angarika' && !PACKAGE_NAME.test(name)) {
    errors.push(
      `${name}: имя пакета должно быть @angarika/<одно lower-case слово> или create-angarika`,
    );
  }

  const exportsField = manifest.exports;
  if (exportsField === undefined) {
    errors.push(`${name}: отсутствует exports`);
    continue;
  }
  if (typeof exportsField !== 'object' || exportsField === null || Array.isArray(exportsField)) {
    errors.push(`${name}: exports должен быть объектом с подпутями`);
    continue;
  }
  for (const subpath of Object.keys(exportsField)) {
    if (!ALLOWED_SUBPATHS.has(subpath)) {
      errors.push(
        `${name}: подпуть "${subpath}" не входит в разрешённые ADR 0009 (${[...ALLOWED_SUBPATHS].join(', ')})`,
      );
    }
    if (subpath !== './package.json') entryCount += 1;
  }
}

const goldenPath = join(ROOT, 'scripts', 'public-api.golden.json');
if (!existsSync(goldenPath)) {
  errors.push('scripts/public-api.golden.json отсутствует: выполните check:public-api --update');
} else {
  const golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
  const maps = [golden.runtime ?? {}, golden.types ?? {}];
  const reported = new Set();
  for (const map of maps) {
    for (const [name, entries] of Object.entries(map)) {
      if (typeof entries !== 'object' || entries === null) continue;
      for (const names of Object.values(entries)) {
        if (!Array.isArray(names)) continue;
        for (const exportName of names) {
          exportCount += 1;
          if (!EXPORT_NAME.test(exportName)) {
            const key = `${name}:${exportName}`;
            if (!reported.has(key)) {
              reported.add(key);
              errors.push(
                `${name}: публичное имя "${exportName}" должно быть PascalCase, camelCase или UPPER_SNAKE_CASE`,
              );
            }
          }
          if (BANNED_SUFFIX.test(exportName)) {
            const key = `${name}:${exportName}:suffix`;
            if (!reported.has(key)) {
              reported.add(key);
              errors.push(
                `${name}: публичное имя "${exportName}" использует запрещённый суффикс Impl/Manager/Helper`,
              );
            }
          }
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error('naming: ошибки стандарта имён ADR 0009:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `naming: OK — ${packageCount} пакетов, ${entryCount} подпутей, ${exportCount} публичных имён`,
  );
}
