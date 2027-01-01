import { PGlite } from '@electric-sql/pglite';
import { describeUserContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { createPostgresUserStore } from './user.js';

const db = new PGlite();
describeUserContract('PostgresUserStore', {
  create: () => createPostgresUserStore(db, { table: 'user_contract' }),
  cleanup: async () => {
    await db.query('DELETE FROM user_contract');
  },
});

afterAll(async () => {
  await db.query('DROP TABLE IF EXISTS user_contract');
  await db.close();
});
