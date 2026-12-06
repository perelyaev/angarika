#!/usr/bin/env node
/**
 * SQLite backup для single-node Angarika: VACUUM INTO + проверка restore.
 *
 *   node scripts/backup-sqlite.mjs <db> <backup-dir>
 *
 * Живой WAL-файл нельзя копировать через cp: получится битая или
 * неконсистентная копия. VACUUM INTO делает консистентный снимок.
 * Бэкап без успешного integrity_check и чтения таблиц считается отсутствующим.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = resolve(process.argv[2] ?? 'demo/.data/demo.sqlite');
const backupDir = resolve(process.argv[3] ?? 'backups');

mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
const target = join(backupDir, `backup-${stamp}.sqlite`);
const quoted = target.replaceAll("'", "''");

const source = new DatabaseSync(dbPath);
try {
  source.exec(`VACUUM INTO '${quoted}'`);
} finally {
  source.close();
}

const copy = new DatabaseSync(target, { readOnly: true });
try {
  const integrity = copy.prepare('PRAGMA integrity_check').get();
  const check = integrity?.['integrity_check'];
  if (check !== 'ok') {
    throw new Error(`backup integrity_check: ${String(check)}`);
  }

  const tables = copy
    .prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'")
    .get();
  const count = Number(tables?.['count'] ?? 0);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('backup: не удалось прочитать sqlite_master');
  }

  console.log(JSON.stringify({ ok: true, target, tables: count }));
} finally {
  copy.close();
}
