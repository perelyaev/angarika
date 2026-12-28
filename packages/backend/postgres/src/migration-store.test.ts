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

  it('экранирует reserved word в имени таблицы', async () => {
    const store = createPostgresMigrationStore(db, { table: 'select' });

    try {
      await store.setup();
      await store.transaction(async (driver) => {
        await driver.record({
          id: '001_select',
          checksum: 'checksum',
          appliedAt: '2026-12-25T00:00:00.000Z',
          executionMs: 1,
        });
      });
      await expect(store.applied()).resolves.toMatchObject([{ id: '001_select' }]);
    } finally {
      await db.query('DROP TABLE IF EXISTS "select"');
    }
  });
});

describe('PostgresMigrationStore: порядок и откат', () => {
  it('берёт advisory lock в транзакции миграции', async () => {
    const queries: string[] = [];
    const proxy = {
      query: async (
        sql: string,
        values?: unknown[],
      ): Promise<{ rows: Record<string, unknown>[] }> => {
        queries.push(sql);
        const result = await db.query(sql, values);
        return { rows: result.rows as Record<string, unknown>[] };
      },
      exec: (sql: string) => db.exec(sql),
    };
    const store = createPostgresMigrationStore(proxy, { table: 'migrations_lock' });

    try {
      await store.setup();
      await store.transaction(() => Promise.resolve());
      expect(queries.some((sql) => sql.includes('pg_advisory_xact_lock'))).toBe(true);
    } finally {
      await db.query('DROP TABLE IF EXISTS migrations_lock');
    }
  });

  it('порядок применения не зависит от applied_at и лексикографии id', async () => {
    const store = createPostgresMigrationStore(db, { table: 'migrations_order' });

    try {
      await store.setup();
      await store.transaction(async (driver) => {
        await driver.record({
          id: '999_later_time',
          checksum: 'c1',
          appliedAt: '2026-12-25T01:00:00.000Z',
          executionMs: 1,
        });
      });
      await store.transaction(async (driver) => {
        await driver.record({
          id: '001_earlier_time',
          checksum: 'c2',
          appliedAt: '2026-12-25T00:00:00.000Z',
          executionMs: 1,
        });
      });

      const applied = await store.applied();
      expect(applied.map(({ id }) => id)).toEqual(['999_later_time', '001_earlier_time']);
    } finally {
      await db.query('DROP TABLE IF EXISTS migrations_order');
    }
  });

  it('откат миграции удаляет и DDL, и запись журнала', async () => {
    const store = createPostgresMigrationStore(db, { table: 'migrations_rollback' });

    try {
      await store.setup();
      await expect(
        store.transaction(async (driver) => {
          await driver.exec('CREATE TABLE rollback_probe (id INTEGER)');
          await driver.record({
            id: '001_rollback',
            checksum: 'c',
            appliedAt: '2026-12-25T00:00:00.000Z',
            executionMs: 1,
          });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      const table = await db.query<{ reg: string | null }>(
        "SELECT to_regclass('rollback_probe') AS reg",
      );
      expect(table.rows[0]?.reg).toBeNull();
      await expect(store.applied()).resolves.toEqual([]);
    } finally {
      await db.query('DROP TABLE IF EXISTS migrations_rollback');
      await db.query('DROP TABLE IF EXISTS rollback_probe');
    }
  });

  it('вторая параллельная транзакция отклоняется, первая не теряет запись', async () => {
    const store = createPostgresMigrationStore(db, { table: 'migrations_concurrent' });

    try {
      await store.setup();
      let finish: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });

      const first = store.transaction(async (driver) => {
        await driver.record({
          id: '001_first',
          checksum: 'c',
          appliedAt: '2026-12-25T00:00:00.000Z',
          executionMs: 1,
        });
        await gate;
      });

      await expect(store.transaction(() => Promise.resolve(undefined))).rejects.toThrow(
        'вложенные',
      );
      finish?.();
      await first;

      await expect(store.applied()).resolves.toMatchObject([{ id: '001_first' }]);
    } finally {
      await db.query('DROP TABLE IF EXISTS migrations_concurrent');
    }
  });
});

describe('PostgresMigrationStore: pg.Pool', () => {
  it('при сбое ROLLBACK уничтожает соединение через release(error)', async () => {
    const released: (Error | undefined)[] = [];
    const client = {
      query: (sql: string) => {
        if (sql === 'ROLLBACK') return Promise.reject(new Error('rollback failed'));
        return Promise.resolve({ rows: [] });
      },
      release: (error?: Error) => {
        released.push(error);
      },
    };
    const pool = {
      query: () => Promise.resolve({ rows: [] }),
      connect: () => Promise.resolve(client),
    };
    const store = createPostgresMigrationStore(pool, { table: 'migrations_pool' });

    await expect(store.transaction(async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    expect(released).toHaveLength(1);
    expect(released[0]?.message).toBe('rollback failed');
  });
});
