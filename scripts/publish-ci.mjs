#!/usr/bin/env node
/**
 * Публикация уже собранного релиза из CI: npm provenance + пропуск версий,
 * которые уже есть в registry. Версия берётся из корневого package.json.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_ORDER, isPublished, waitForPublished } from './release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

function publish(name) {
  execFileSync(
    PNPM,
    ['--filter', name, 'publish', '--access', 'public', '--no-git-checks', '--provenance'],
    {
      cwd: ROOT,
      stdio: 'inherit',
      ...(process.platform === 'win32' ? { shell: true } : {}),
    },
  );
}

let published = 0;

for (const name of PUBLISH_ORDER) {
  if (await isPublished(name, version)) {
    console.log(`skip ${name}@${version}: уже опубликован`);
    continue;
  }

  console.log(`publish ${name}@${version} (provenance)`);
  publish(name);
  await waitForPublished(name, version);
  published += 1;
}

console.log(
  `готово: ${version}; опубликовано ${String(published)}, пропущено ${String(PUBLISH_ORDER.length - published)}`,
);
