import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MigrationRunner,
  MissingDownMigrationError,
  ChecksumMismatchError,
  type Migration,
} from '@angarika/db';
import {
  createMigrationStore as createSqliteMigrationStore,
  MIGRATIONS_TABLE,
  SqliteMigrationStore,
} from './migration-store.js';

let directory: string;
let counter = 0;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'angarika-sqlite-migrations-'));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function databasePath(): string {
  counter += 1;
  return join(directory, `migrations-${String(counter)}.db`);
}

const USERS: Migration = {
  id: '001_users',
  up: 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);',
  down: 'DROP TABLE users;',
};

const POSTS: Migration = {
  id: '002_posts',
  up: 'CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);',
  down: 'DROP TABLE posts;',
};

const MIGRATIONS: readonly Migration[] = [USERS, POSTS];

function tables(path: string): readonly string[] {
  const db = new DatabaseSync(path);

  try {
    return (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as unknown as readonly { name: string }[]
    ).map(({ name }) => name);
  } finally {
    db.close();
  }
}

describe('SqliteMigrationStore', () => {
  it('setup создаёт таблицу с нужными колонками', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });

    await store.setup();
    await store.setup();
    store.close();

    const db = new DatabaseSync(path);
    const columns = (
      db.prepare(`PRAGMA table_info(${MIGRATIONS_TABLE})`).all() as unknown as readonly {
        name: string;
      }[]
    ).map(({ name }) => name);
    db.close();

    expect(columns).toEqual(['id', 'checksum', 'applied_at', 'execution_ms']);
  });

  it('transaction коммитит SQL и запись вместе', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });

    const result = await store.transaction(async (driver) => {
      await driver.exec('CREATE TABLE demo (id INTEGER);');
      expect(await driver.isApplied?.('001_demo')).toBe(false);
      await driver.record({
        id: '001_demo',
        checksum: 'abc',
        appliedAt: '2026-01-02T03:04:05.000Z',
        executionMs: 3,
      });
      expect(await driver.isApplied?.('001_demo')).toBe(true);
      return 'ok';
    });

    expect(result).toBe('ok');
    await expect(store.applied()).resolves.toEqual([
      {
        id: '001_demo',
        checksum: 'abc',
        appliedAt: '2026-01-02T03:04:05.000Z',
        executionMs: 3,
      },
    ]);
    store.close();
    expect(tables(path)).toContain('demo');
  });

  it('ошибка в transaction откатывает и SQL, и запись', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });

    await expect(
      store.transaction(async (driver) => {
        await driver.exec('CREATE TABLE rolled_back (id INTEGER);');
        await driver.record({
          id: '001_bad',
          checksum: 'abc',
          appliedAt: '2026-01-02T03:04:05.000Z',
          executionMs: 1,
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    await expect(store.applied()).resolves.toEqual([]);
    store.close();
    expect(tables(path)).not.toContain('rolled_back');
  });

  it('read-only и отсутствующий файл: история пуста, транзакция запрещена', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path, readOnly: true });

    await expect(store.applied()).resolves.toEqual([]);
    await expect(store.transaction(() => Promise.resolve(undefined))).rejects.toThrow(
      'только для чтения',
    );
    store.close();
  });

  it('read-only видит применённые миграции и не пишет', async () => {
    const path = databasePath();
    const writer = createSqliteMigrationStore({ path });
    await writer.setup();
    await writer.transaction(async (driver) => {
      await driver.exec('CREATE TABLE t (id INTEGER);');
      await driver.record({
        id: '001_t',
        checksum: 'abc',
        appliedAt: '2026-01-02T03:04:05.000Z',
        executionMs: 1,
      });
    });
    writer.close();

    const reader = createSqliteMigrationStore({ path, readOnly: true });
    await expect(reader.applied()).resolves.toHaveLength(1);
    reader.close();
  });

  it('невалидный busyTimeoutMs — RangeError', () => {
    expect(() => createSqliteMigrationStore({ busyTimeoutMs: -1 })).toThrow(RangeError);
    expect(() => createSqliteMigrationStore({ busyTimeoutMs: 1.5 })).toThrow(RangeError);
  });
});

describe('MigrationRunner на SQLite', () => {
  it('apply all → status → rollback на реальном файле', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    const runner = new MigrationRunner({ store, migrations: MIGRATIONS });

    const result = await runner.migrate();
    expect(result.applied.map(({ id }) => id)).toEqual(['001_users', '002_posts']);

    const status = await runner.status();
    expect(status.appliedCount).toBe(2);
    expect(status.pendingCount).toBe(0);
    expect(tables(path)).toEqual([MIGRATIONS_TABLE, 'posts', 'users']);

    const rollback = await runner.rollback({ steps: 1 });
    expect(rollback.rolledBack.map(({ id }) => id)).toEqual(['002_posts']);
    expect(tables(path)).not.toContain('posts');

    await expect(runner.migrate()).resolves.toMatchObject({
      applied: [{ id: '002_posts' }],
    });
    store.close();
  });

  it('идемпотентность: повторный migrate ничего не пишет', async () => {
    const store = createSqliteMigrationStore({ path: databasePath() });
    const runner = new MigrationRunner({ store, migrations: MIGRATIONS });

    await runner.migrate();
    const applied = await store.applied();
    const second = await runner.migrate();

    expect(second.applied).toEqual([]);
    await expect(store.applied()).resolves.toEqual(applied);
    store.close();
  });

  it('падение SQL откатывает DDL и запись', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    const broken: readonly Migration[] = [
      USERS,
      { id: '002_broken', up: 'CREATE TABLE broken (id INTEGER); SELECT * FROM missing_table;' },
    ];
    const runner = new MigrationRunner({ store, migrations: broken });

    await expect(runner.migrate()).rejects.toMatchObject({ code: 'migration_execution' });
    const status = await runner.status();
    expect(status.applied.map(({ id }) => id)).toEqual(['001_users']);
    expect(tables(path)).not.toContain('broken');
    store.close();
  });

  it('checksum mismatch: файл изменился после применения', async () => {
    const store = createSqliteMigrationStore({ path: databasePath() });
    await new MigrationRunner({ store, migrations: MIGRATIONS }).migrate();

    const changed: readonly Migration[] = [
      { id: '001_users', up: 'CREATE TABLE users (id INTEGER, email TEXT, name TEXT);' },
      POSTS,
    ];

    await expect(
      new MigrationRunner({ store, migrations: changed }).migrate(),
    ).rejects.toBeInstanceOf(ChecksumMismatchError);
    store.close();
  });

  it('rollback без down — MissingDownMigrationError', async () => {
    const store = createSqliteMigrationStore({ path: databasePath() });
    const migrations: readonly Migration[] = [{ id: '001_users', up: 'SELECT 1;' }];
    const runner = new MigrationRunner({ store, migrations });
    await runner.migrate();

    await expect(runner.rollback()).rejects.toBeInstanceOf(MissingDownMigrationError);
    store.close();
  });

  it('seeds выполняются в транзакции и видят схему миграций', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    const runner = new MigrationRunner({
      store,
      migrations: MIGRATIONS,
      seeds: [
        { name: '001_users', sql: "INSERT INTO users (id, email) VALUES (1, 'a@b.c');" },
        { name: '002_posts', sql: 'INSERT INTO posts (id, user_id) VALUES (1, 1);' },
      ],
    });

    await runner.migrate();
    const result = await runner.seed();

    expect(result).toEqual({ dryRun: false, seeds: ['001_users', '002_posts'], executed: 2 });
    store.close();

    const db = new DatabaseSync(path);
    const users = db.prepare('SELECT COUNT(*) AS count FROM users').get() as unknown as {
      count: number;
    };
    db.close();
    expect(users.count).toBe(1);
  });
});

describe('SqliteMigrationStore: закрытие', () => {
  it('close идемпотентен', () => {
    const store: SqliteMigrationStore = createSqliteMigrationStore();
    store.close();
    expect(() => {
      store.close();
    }).not.toThrow();
  });
});
