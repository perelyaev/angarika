import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe } from 'vitest';
import { describeBillingStoreContract } from './testing.js';
import { createMemoryBillingStore } from './memory-store.js';
import { billingSchemaMigration } from './migrations.js';
import { createSqliteBillingStore } from './sqlite-store.js';

const opened: DatabaseSync[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close();
    } catch {
      // Уже закрыто тестом.
    }
  }
});

describe('BillingStore: два адаптера проходят один контракт', () => {
  describeBillingStoreContract('memory', () => createMemoryBillingStore());

  describeBillingStoreContract('sqlite', () => {
    const db = new DatabaseSync(':memory:');
    opened.push(db);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(billingSchemaMigration.up);
    return createSqliteBillingStore({ db });
  });
});
