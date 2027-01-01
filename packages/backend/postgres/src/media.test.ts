import { PGlite } from '@electric-sql/pglite';
import { describeMediaContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { createPostgresMediaStore } from './media.js';

const db = new PGlite();
describeMediaContract('PostgresMediaStore', {
  create: () => createPostgresMediaStore(db, { table: 'media_contract' }),
  cleanup: async () => {
    await db.query('DELETE FROM media_contract');
  },
});

afterAll(async () => {
  await db.query('DROP TABLE IF EXISTS media_contract');
  await db.close();
});
