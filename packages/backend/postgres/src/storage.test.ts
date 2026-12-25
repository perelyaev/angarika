import { afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { describeStorageContract } from '@angarika/testing';
import { PostgresStorage, createPostgresStorage } from './storage.js';

const db = new PGlite();
const CONTRACT_TABLE = 'kv_contract';

describeStorageContract('PostgresStorage', {
  create: () => createPostgresStorage(db, { table: CONTRACT_TABLE }),
  cleanup: async () => {
    await db.query(`DROP TABLE IF EXISTS ${CONTRACT_TABLE}`);
  },
});

afterAll(async () => {
  await db.close();
});

describe('PostgresStorage: валидация и JSON', () => {
  it('отклоняет невалидное имя таблицы', () => {
    expect(() => new PostgresStorage(db, { table: 'Bad-Name' })).toThrow(RangeError);
    expect(() => new PostgresStorage(db, { table: 'x; DROP TABLE kv' })).toThrow(RangeError);
  });

  it('отклоняет невалидный TTL синхронно', async () => {
    const storage = await createPostgresStorage(db, { table: 'kv_ttl' });

    try {
      expect(() => storage.set('x', 1, { ttlMs: 0 })).toThrow(RangeError);
      expect(() => storage.set('x', 1, { ttlMs: Number.NaN })).toThrow(RangeError);
    } finally {
      await db.query('DROP TABLE IF EXISTS kv_ttl');
    }
  });

  it('отклоняет не-JSON значение', async () => {
    const storage = await createPostgresStorage(db, { table: 'kv_json' });

    try {
      expect(() => storage.set('x', undefined)).toThrow(TypeError);
      expect(() => storage.set('x', () => 1)).toThrow(TypeError);
      await storage.set('x', { nested: [1, true, null] });
      await expect(storage.get('x')).resolves.toEqual({ nested: [1, true, null] });
    } finally {
      await db.query('DROP TABLE IF EXISTS kv_json');
    }
  });

  it('sweep удаляет только просроченные ключи', async () => {
    const storage = await createPostgresStorage(db, { table: 'kv_sweep' });

    try {
      await storage.set('short', 1, { ttlMs: 20 });
      await storage.set('long', 2, { ttlMs: 60_000 });
      await new Promise((resolve) => setTimeout(resolve, 50));

      await expect(storage.sweep()).resolves.toBe(1);
      await expect(storage.keys()).resolves.toEqual(['long']);
    } finally {
      await db.query('DROP TABLE IF EXISTS kv_sweep');
    }
  });
});
