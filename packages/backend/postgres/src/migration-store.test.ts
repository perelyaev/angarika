import { afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { describeMigrationStoreContract } from '@angarika/testing';
import { PostgresMigrationStore, createPostgresMigrationStore } from './migration-store.js';

const db = new PGlite();
const TABLE = 'migrations_contract';

describeMigrationStoreContract('PostgresMigrationStore', {
  create: () => createPostgresMigrationStore(db, { table: TABLE }),
  cleanup: async () => {
    await db.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await db.query('DROP TABLE IF EXISTS contract_probe');
    await db.query('DROP TABLE IF EXISTS contract_rolled_back');
  },
});

afterAll(async () => {
  await db.close();
});

describe('PostgresMigrationStore: валидация', () => {
  it('отклоняет невалидное имя таблицы', () => {
    expect(() => new PostgresMigrationStore(db, { table: 'Bad-Name' })).toThrow(RangeError);
  });

  it('applied без setup возвращает пустую историю', async () => {
    const store = createPostgresMigrationStore(db, { table: 'migrations_missing' });
    await expect(store.applied()).resolves.toEqual([]);
  });
});
