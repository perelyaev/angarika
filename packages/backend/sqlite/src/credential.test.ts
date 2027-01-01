import { DatabaseSync } from 'node:sqlite';
import { describeCredentialContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { SqliteCredentialStore, SqliteUserStore } from './user.js';

const db = new DatabaseSync(':memory:');
describeCredentialContract('SqliteCredentialStore', {
  create: async () => {
    const users = new SqliteUserStore({ db });
    await users.insert({
      id: 'u1',
      username: 'alice',
      passwordHash: 'hash',
      role: 'owner',
      createdAt: 1,
      createdBy: 'owner',
    });
    return new SqliteCredentialStore({ db });
  },
  cleanup: () => {
    db.exec('DELETE FROM angarika_user_store');
  },
});

afterAll(() => {
  db.close();
});
