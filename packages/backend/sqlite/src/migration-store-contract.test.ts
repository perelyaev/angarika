import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { describeMigrationStoreContract } from '@angarika/testing';
import { createMigrationStore, type SqliteMigrationStore } from './migration-store.js';

const directories: string[] = [];
const stores: SqliteMigrationStore[] = [];

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'angarika-migration-contract-'));
  directories.push(directory);
  return join(directory, 'app.sqlite');
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describeMigrationStoreContract('SqliteMigrationStore', {
  create: () => {
    const store = createMigrationStore({ path: databasePath() });
    stores.push(store);
    return store;
  },
});
