import { PGlite } from '@electric-sql/pglite';
import { describeCredentialContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { PostgresCredentialStore, createPostgresUserStore } from './user.js';

const db = new PGlite();
describeCredentialContract('PostgresCredentialStore', {
  create: async () => {
    const users = await createPostgresUserStore(db, { table: 'credential_users' });
    await users.insert({
      id: 'u1',
      username: 'alice',
      passwordHash: 'hash',
      role: 'owner',
      createdAt: 1,
      createdBy: 'owner',
    });
    return new PostgresCredentialStore(db, { table: 'credential_users' });
  },
  cleanup: async () => {
    await db.query('DELETE FROM credential_users');
  },
});

afterAll(async () => {
  await db.query('DROP TABLE IF EXISTS credential_users');
  await db.close();
});
