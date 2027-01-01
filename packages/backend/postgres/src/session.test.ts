import { PGlite } from '@electric-sql/pglite';
import { describeSessionContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { createPostgresSessionStore } from './session.js';

const db = new PGlite();
describeSessionContract('PostgresSessionStore', {
  create: () => createPostgresSessionStore(db, { table: 'session_contract' }),
  cleanup: async () => {
    await db.query('DELETE FROM session_contract');
  },
});

afterAll(async () => {
  await db.query('DROP TABLE IF EXISTS session_contract');
  await db.close();
});
