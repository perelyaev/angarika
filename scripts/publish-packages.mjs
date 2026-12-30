#!/usr/bin/env node
/**
 * Публикует только те пакеты, чьей версии ещё нет в registry.
 *
 * Вызывается changesets/action после version-PR. Использует `pnpm publish`
 * (trusted publishing/OIDC), а не npm CLI: pnpm 11.28 умеет OIDC и не
 * требует NPM_TOKEN.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_ORDER, isPublished, waitForPublished } from './release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

function manifestVersion(name) {
  for (const group of ['backend', 'frontend', 'tools']) {
    const base = join(ROOT, 'packages', group);
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(base, entry.name, 'package.json');
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (manifest.name === name) return manifest.version;
      } catch {
        // не пакет
      }
    }
  }
  return undefined;
}

function publish(name, version) {
  const distTag = version.includes('-') ? 'next' : 'latest';
  execFileSync(
    PNPM,
    [
      '--filter',
      name,
      'publish',
      '--access',
      'public',
      '--no-git-checks',
      '--provenance',
      '--tag',
      distTag,
    ],
    {
      cwd: ROOT,
      stdio: 'inherit',
      ...(process.platform === 'win32' ? { shell: true } : {}),
    },
  );
}

function tag(name, version) {
  const value = `${name}@${version}`;
  try {
    execFileSync('git', ['tag', value], { cwd: ROOT, stdio: 'ignore' });
  } catch {
    return;
  }
  execFileSync('git', ['push', 'origin', value], { cwd: ROOT, stdio: 'inherit' });
}

let published = 0;
for (const name of PUBLISH_ORDER) {
  const version = manifestVersion(name);
  if (version === undefined) throw new Error(`publish-packages: нет манифеста ${name}`);

  if (await isPublished(name, version)) {
    console.log(`skip ${name}@${version}: уже опубликован`);
    continue;
  }

  console.log(`publish ${name}@${version} (pnpm/OIDC)`);
  publish(name, version);
  await waitForPublished(name, version);
  tag(name, version);
  published += 1;
}

console.log(`publish-packages: опубликовано ${String(published)}`);
