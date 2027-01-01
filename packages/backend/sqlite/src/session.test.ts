import { DatabaseSync } from 'node:sqlite';
import { describeSessionContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import { SqliteSessionStore } from './session.js';

const db = new DatabaseSync(':memory:');
describeSessionContract('SqliteSessionStore', {
  create: () => new SqliteSessionStore({ db }),
  cleanup: () => {
    db.exec('DELETE FROM angarika_session_store');
  },
});

describe('SqliteSessionStore: детали', () => {
  it('перезаписывает сессию с тем же tokenHash', async () => {
    const store = new SqliteSessionStore({ db, table: 'session_overwrite' });
    await store.create({
      tokenHash: 'h',
      id: 's',
      actorId: 'owner',
      csrfToken: 'first',
      createdAt: 1_000,
      expiresAt: 5_000,
      ip: null,
      userAgent: null,
    });
    await store.create({
      tokenHash: 'h',
      id: 's',
      actorId: 'owner',
      csrfToken: 'second',
      createdAt: 1_000,
      expiresAt: 5_000,
      ip: null,
      userAgent: null,
    });
    const found = await store.find('h', 1_000);
    expect(found.kind === 'valid' ? found.record.csrfToken : null).toBe('second');
  });
});
