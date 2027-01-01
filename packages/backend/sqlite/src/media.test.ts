import { DatabaseSync } from 'node:sqlite';
import { describeMediaContract } from '@angarika/testing';
import { afterAll } from 'vitest';
import { SqliteMediaStore } from './media.js';

const db = new DatabaseSync(':memory:');
describeMediaContract('SqliteMediaStore', {
  create: () => new SqliteMediaStore({ db }),
  cleanup: () => {
    db.exec('DELETE FROM angarika_media_store');
  },
});

afterAll(() => {
  db.close();
});
