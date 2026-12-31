/**
 * Синхронизирует версию ядра с манифестами после `changeset version`.
 *
 * Changesets обновляет только `package.json`, а `VERSION` в `@angarika/core`
 * и корневая версия репозитория остаются прежними — из-за этого падал
 * `version.test.ts`. Скрипт запускается из `pnpm changeset:version`, поэтому
 * Version Packages PR приходит уже согласованным.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const coreManifestPath = new URL('packages/backend/core/package.json', root);
const coreIndexPath = new URL('packages/backend/core/src/index.ts', root);
const rootManifestPath = new URL('package.json', root);

const coreVersion = JSON.parse(readFileSync(coreManifestPath, 'utf8')).version;
if (typeof coreVersion !== 'string' || coreVersion.trim() === '') {
  throw new Error('sync-version: в packages/backend/core/package.json нет version');
}

const indexSource = readFileSync(coreIndexPath, 'utf8');
const nextIndex = indexSource.replace(
  /export const VERSION = '[^']*';/u,
  `export const VERSION = '${coreVersion}';`,
);
if (nextIndex === indexSource) {
  const already = new RegExp(
    `export const VERSION = '${coreVersion.replaceAll('.', '\\.')}';`,
    'u',
  );
  if (!already.test(indexSource)) {
    throw new Error('sync-version: не найден `export const VERSION = ...` в core/src/index.ts');
  }
} else {
  writeFileSync(coreIndexPath, nextIndex);
}

const rootManifestSource = readFileSync(rootManifestPath, 'utf8');
const nextRoot = rootManifestSource.replace(/"version": "[^"]*"/u, `"version": "${coreVersion}"`);
if (nextRoot !== rootManifestSource) writeFileSync(rootManifestPath, nextRoot);

console.log(`sync-version: ${coreVersion} — core/src/index.ts и корневой пакет`);
