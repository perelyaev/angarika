#!/usr/bin/env node
/**
 * Публикация уже собранного релиза из CI: npm provenance + пропуск версий,
 * которые уже есть в registry. Версия берётся из корневого package.json.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISH_ORDER, isPublished, waitForPublished } from './release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const distTag = version.includes('-') ? 'next' : 'latest';

// Публикуем только тег, совпадающий с версией, и только если все манифесты
// уже на этой версии: иначе workflow может уехать в npm с чужим кодом.
const tagRef = process.env.GITHUB_REF ?? '';
if (process.env.GITHUB_ACTIONS === 'true') {
  if (!tagRef.startsWith('refs/tags/v')) {
    throw new Error(`publish-ci: публикация только с тега, получено ${JSON.stringify(tagRef)}`);
  }
  const tag = tagRef.slice('refs/tags/'.length);
  if (tag !== `v${version}`) {
    throw new Error(`publish-ci: тег ${tag} не совпадает с версией v${version}`);
  }
}

const manifestVersions = new Map();
for (const group of ['backend', 'frontend', 'tools']) {
  const base = join(ROOT, 'packages', group);
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(base, entry.name, 'package.json');
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifestVersions.set(manifest.name, manifest.version);
    } catch {
      // Не пакет (или ещё не создан) — пропускаем.
    }
  }
}

for (const name of PUBLISH_ORDER) {
  const actual = manifestVersions.get(name);
  if (actual !== version) {
    throw new Error(`publish-ci: ${name}@${actual ?? '?'} ≠ ${version}`);
  }
}

function publish(name) {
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * npm/Rekor иногда отвечает transient 409 («equivalent tlog entry»), хотя
 * пакет уже принят. Проверяем registry после ошибки и повторяем с backoff,
 * не превращая частично опубликованный релиз в ручной rerun.
 */
async function publishWithRetry(name) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    if (await isPublished(name, version)) {
      console.log(`skip ${name}@${version}: уже опубликован`);
      return false;
    }

    try {
      console.log(`publish ${name}@${version} (provenance, попытка ${String(attempt)})`);
      publish(name);
      await waitForPublished(name, version);
      return true;
    } catch (error) {
      // 409 от Rekor часто означает, что пакет уже принят: не публикуем повторно.
      if (await isPublished(name, version).catch(() => false)) {
        console.log(`ok ${name}@${version}: пакет уже в registry после ошибки`);
        return true;
      }
      if (attempt === 4) throw error;
      const delayMs = 1_000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
      console.log(`retry ${name}@${version} через ${String(delayMs)} мс`);
      await sleep(delayMs);
    }
  }
  return false;
}

let published = 0;

for (const name of PUBLISH_ORDER) {
  if (await publishWithRetry(name)) published += 1;
}

console.log(
  `готово: ${version}; опубликовано ${String(published)}, пропущено ${String(PUBLISH_ORDER.length - published)}`,
);
