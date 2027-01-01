import { DatabaseSync } from 'node:sqlite';
import { describeUserContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { SqliteUserStore } from './user.js';

const db = new DatabaseSync(':memory:');
describeUserContract('SqliteUserStore', {
  create: () => new SqliteUserStore({ db }),
  cleanup: () => {
    db.exec('DELETE FROM angarika_user_store');
  },
});

afterAll(() => {
  db.close();
});
