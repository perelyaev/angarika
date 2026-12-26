#!/usr/bin/env node
/**
 * node:sqlite — встроенный модуль Node 24+. Проверяем, что на текущем Node
 * он работает и не печатает ExperimentalWarning: предупреждение в stderr
 * ломает чистые логи приложений и означает незакреплённый engines.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sqliteManifest = JSON.parse(
  readFileSync(join(ROOT, 'packages/backend/sqlite/package.json'), 'utf8'),
);
if (sqliteManifest.engines?.node !== '>=24') {
  console.error(
    `check:node-sqlite: @angarika/sqlite engines.node должен быть ">=24", сейчас ${JSON.stringify(sqliteManifest.engines?.node)}`,
  );
  process.exitCode = 1;
}

const probe = spawnSync(
  process.execPath,
  [
    '--input-type=module',
    '--eval',
    "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE t (x INTEGER)'); db.close();",
  ],
  { encoding: 'utf8' },
);

if (probe.status !== 0) {
  console.error('check:node-sqlite: импорт/использование node:sqlite упали');
  console.error(probe.stderr);
  process.exitCode = 1;
} else {
  const warnings = [...probe.stderr.matchAll(/ExperimentalWarning[^\n]*/gu)].map(
    (match) => match[0],
  );
  if (warnings.length > 0) {
    console.error('check:node-sqlite: ExperimentalWarning в stderr:');
    for (const warning of warnings) console.error(`  ${warning}`);
    process.exitCode = 1;
  } else {
    console.log(`node:sqlite: OK — ${process.version}, без ExperimentalWarning`);
  }
}
