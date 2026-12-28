import { describe, expect, it } from 'vitest';
import { checksumOf } from './checksum.js';
import {
  ChecksumMismatchError,
  DuplicateMigrationError,
  MigrationExecutionError,
  MigrationOrderError,
  MissingDownMigrationError,
  SeedExecutionError,
} from './errors.js';
import { MigrationRunner } from './runner.js';
import type { Migration, MigrationDriver, MigrationRecord, MigrationStore, Seed } from './types.js';

/**
 * In-memory порт с честной транзакцией: снимок откатывается при ошибке.
 * Раннер тестируется без SQLite — так проверяется именно контракт, а не
 * поведение конкретного драйвера.
 */
class FakeStore implements MigrationStore {
  rows: MigrationRecord[] = [];
  executed: string[] = [];
  setups = 0;
  failOnSql: string | null = null;

  setup(): Promise<void> {
    this.setups += 1;
    return Promise.resolve();
  }

  applied(): Promise<readonly MigrationRecord[]> {
    return Promise.resolve([...this.rows]);
  }

  async transaction<T>(work: (driver: MigrationDriver) => Promise<T>): Promise<T> {
    const rowsBefore = [...this.rows];
    const executedBefore = [...this.executed];

    const driver: MigrationDriver = {
      exec: (sql: string): Promise<void> => {
        if (this.failOnSql !== null && sql.includes(this.failOnSql)) {
          throw new Error('SQLite: no such table: broken');
        }
        this.executed.push(sql);
        return Promise.resolve();
      },
      record: (record: MigrationRecord): Promise<void> => {
        this.rows.push(record);
        return Promise.resolve();
      },
      remove: (id: string): Promise<void> => {
        this.rows = this.rows.filter((row) => row.id !== id);
        return Promise.resolve();
      },
    };

    try {
      return await work(driver);
    } catch (error) {
      this.rows = rowsBefore;
      this.executed = executedBefore;
      throw error;
    }
  }
}

const NOW = new Date('2026-01-02T03:04:05.000Z');

const USERS: Migration = {
  id: '001_users',
  up: 'CREATE TABLE users (id INTEGER);',
  down: 'DROP TABLE users;',
};

const POSTS: Migration = {
  id: '002_posts',
  up: 'CREATE TABLE posts (id INTEGER);',
  down: 'DROP TABLE posts;',
};

const TAGS: Migration = {
  id: '003_tags',
  up: 'CREATE TABLE tags (id INTEGER);',
  down: 'DROP TABLE tags;',
};

const MIGRATIONS: readonly Migration[] = [USERS, POSTS, TAGS];

const SEEDS: readonly Seed[] = [
  { name: '001_users', sql: 'INSERT INTO users (id) VALUES (1);' },
  { name: '002_posts', sql: 'INSERT INTO posts (id) VALUES (1);' },
];

function createRunner(
  store: FakeStore,
  migrations: readonly Migration[] = MIGRATIONS,
  seeds: readonly Seed[] = [],
): MigrationRunner {
  return new MigrationRunner({ store, migrations, seeds, now: () => NOW });
}

function manualRecord(id: string): MigrationRecord {
  return {
    id,
    checksum: checksumOf(MIGRATIONS.find((migration) => migration.id === id)?.up ?? id),
    appliedAt: NOW.toISOString(),
    executionMs: 1,
  };
}

describe('MigrationRunner.migrate', () => {
  it('применяет все миграции в строгом порядке', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);

    const result = await runner.migrate();

    expect(result.dryRun).toBe(false);
    expect(result.applied.map(({ id }) => id)).toEqual(['001_users', '002_posts', '003_tags']);
    expect(result.pending).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(store.executed).toEqual(MIGRATIONS.map(({ up }) => up));
    expect(store.rows.map(({ id }) => id)).toEqual(['001_users', '002_posts', '003_tags']);
    expect(store.rows[0]).toMatchObject({
      checksum: checksumOf(USERS.up),
      appliedAt: NOW.toISOString(),
    });
    expect(store.setups).toBe(1);
  });

  it('пропускает миграцию, применённую другим инстансом под локом', async () => {
    const store = new FakeStore();
    const transaction = store.transaction.bind(store);
    store.transaction = (work) =>
      transaction((driver) =>
        work({
          ...driver,
          isApplied: (id) => Promise.resolve(id === '001_users'),
        }),
      );

    const result = await createRunner(store).migrate();

    expect(result.applied.map(({ id }) => id)).toEqual(['002_posts', '003_tags']);
    expect(result.skipped).toContain('001_users');
    expect(store.executed).not.toContain(USERS.up);
  });

  it('повторный запуск идемпотентен', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);

    await runner.migrate();
    const executedBefore = [...store.executed];
    const second = await runner.migrate();

    expect(second.applied).toEqual([]);
    expect(second.pending).toEqual([]);
    expect(second.skipped).toEqual(['001_users', '002_posts', '003_tags']);
    expect(store.executed).toEqual(executedBefore);
    expect(store.rows).toHaveLength(3);
  });

  it('dry-run ничего не пишет и отдаёт план', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);

    const result = await runner.migrate({ dryRun: true });

    expect(result).toEqual({
      dryRun: true,
      applied: [],
      skipped: [],
      pending: ['001_users', '002_posts', '003_tags'],
    });
    expect(store.rows).toEqual([]);
    expect(store.executed).toEqual([]);
    expect(store.setups).toBe(0);
  });

  it('checksum применённой миграции проверяется', async () => {
    const store = new FakeStore();
    await createRunner(store).migrate();

    const changed = MIGRATIONS.map((migration) =>
      migration.id === '001_users'
        ? { ...migration, up: 'CREATE TABLE users (id INTEGER, email TEXT);' }
        : migration,
    );
    const runner = createRunner(store, changed);

    await expect(runner.migrate()).rejects.toBeInstanceOf(ChecksumMismatchError);
    await expect(runner.status()).rejects.toMatchObject({ code: 'checksum_mismatch' });
  });

  it('дубликат определения — DuplicateMigrationError', () => {
    const store = new FakeStore();

    expect(() => createRunner(store, [USERS, USERS])).toThrow(DuplicateMigrationError);
  });

  it('история не префикс файлов — MigrationOrderError', async () => {
    const store = new FakeStore();
    store.rows = [manualRecord('001_users'), manualRecord('003_tags')];

    await expect(createRunner(store).migrate()).rejects.toBeInstanceOf(MigrationOrderError);
  });

  it('применённая миграция без файла — MigrationOrderError', async () => {
    const store = new FakeStore();
    store.rows = [manualRecord('001_users'), manualRecord('004_unknown')];

    await expect(createRunner(store).status()).rejects.toBeInstanceOf(MigrationOrderError);
  });

  it('падение SQL откатывает транзакцию миграции', async () => {
    const store = new FakeStore();
    const broken: readonly Migration[] = [
      USERS,
      { id: '002_broken', up: 'CREATE TABLE broken (id INTEGER);' },
    ];

    store.failOnSql = 'CREATE TABLE broken';

    await expect(createRunner(store, broken).migrate()).rejects.toMatchObject({
      code: 'migration_execution',
    });
    expect(store.rows.map(({ id }) => id)).toEqual(['001_users']);
    expect(store.executed).toEqual(['CREATE TABLE users (id INTEGER);']);

    store.failOnSql = null;
    const status = await createRunner(store, broken).status();
    expect(status.appliedCount).toBe(1);
    expect(status.pending.map(({ id }) => id)).toEqual(['002_broken']);
  });
});

describe('MigrationRunner.status', () => {
  it('applied/pending и счётчики', async () => {
    const store = new FakeStore();
    store.rows = [manualRecord('001_users')];
    const runner = createRunner(store);

    const status = await runner.status();

    expect(status.appliedCount).toBe(1);
    expect(status.pendingCount).toBe(2);
    expect(status.lastAppliedId).toBe('001_users');
    expect(status.migrations.map(({ id, status: value }) => [id, value])).toEqual([
      ['001_users', 'applied'],
      ['002_posts', 'pending'],
      ['003_tags', 'pending'],
    ]);
    expect(status.pending[0]).toMatchObject({
      id: '002_posts',
      appliedAt: null,
      executionMs: null,
    });
  });
});

describe('MigrationRunner.rollback', () => {
  it('откатывает один шаг по умолчанию', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);
    await runner.migrate();

    const result = await runner.rollback();

    expect(result.dryRun).toBe(false);
    expect(result.rolledBack.map(({ id }) => id)).toEqual(['003_tags']);
    expect(result.remaining).toEqual(['001_users', '002_posts']);
    expect(store.executed.at(-1)).toBe('DROP TABLE tags;');
    expect(store.rows.map(({ id }) => id)).toEqual(['001_users', '002_posts']);
  });

  it('steps больше применённых — откат всех в обратном порядке', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);
    await runner.migrate();

    const result = await runner.rollback({ steps: 99 });

    expect(result.rolledBack.map(({ id }) => id)).toEqual(['003_tags', '002_posts', '001_users']);
    expect(result.remaining).toEqual([]);
    expect(store.rows).toEqual([]);
  });

  it('без применённых миграций — no-op', async () => {
    const store = new FakeStore();
    const result = await createRunner(store).rollback({ steps: 2 });

    expect(result).toEqual({ dryRun: false, rolledBack: [], remaining: [] });
  });

  it('dry-run отдаёт план и не трогает БД', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);
    await runner.migrate();
    const rowsBefore = [...store.rows];

    const result = await runner.rollback({ steps: 2, dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.rolledBack.map(({ id }) => id)).toEqual(['003_tags', '002_posts']);
    expect(result.remaining).toEqual(['001_users']);
    expect(store.rows).toEqual(rowsBefore);
  });

  it('нет down — ошибка до первого SQL, серия не откатывается частично', async () => {
    const store = new FakeStore();
    const noDown = MIGRATIONS.map((migration) =>
      migration.id === '002_posts' ? { id: migration.id, up: migration.up } : migration,
    );
    const runner = createRunner(store, noDown);
    await runner.migrate();
    const executedBefore = [...store.executed];
    const rowsBefore = [...store.rows];

    await expect(runner.rollback({ steps: 2 })).rejects.toBeInstanceOf(MissingDownMigrationError);
    expect(store.executed).toEqual(executedBefore);
    expect(store.rows).toEqual(rowsBefore);
  });

  it('невалидный steps — RangeError', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);

    await expect(runner.rollback({ steps: 0 })).rejects.toBeInstanceOf(RangeError);
  });

  it('падение down откатывает транзакцию и оставляет запись', async () => {
    const store = new FakeStore();
    const runner = createRunner(store);
    await runner.migrate();

    store.failOnSql = 'DROP TABLE tags';

    await expect(runner.rollback()).rejects.toBeInstanceOf(MigrationExecutionError);
    expect(store.rows.map(({ id }) => id)).toEqual(['001_users', '002_posts', '003_tags']);
  });
});

describe('MigrationRunner.seed', () => {
  it('выполняет сиды по порядку', async () => {
    const store = new FakeStore();
    const runner = createRunner(store, MIGRATIONS, SEEDS);

    const result = await runner.seed();

    expect(result).toEqual({ dryRun: false, seeds: ['001_users', '002_posts'], executed: 2 });
    expect(store.executed).toEqual([
      'INSERT INTO users (id) VALUES (1);',
      'INSERT INTO posts (id) VALUES (1);',
    ]);
  });

  it('dry-run не выполняет SQL', async () => {
    const store = new FakeStore();
    const runner = createRunner(store, MIGRATIONS, SEEDS);

    const result = await runner.seed({ dryRun: true });

    expect(result).toEqual({ dryRun: true, seeds: ['001_users', '002_posts'], executed: 0 });
    expect(store.executed).toEqual([]);
  });

  it('падение сида — SeedExecutionError с откатом', async () => {
    const store = new FakeStore();
    const runner = createRunner(store, MIGRATIONS, [
      { name: '001_ok', sql: 'INSERT INTO ok (id) VALUES (1);' },
      { name: '002_bad', sql: 'INSERT INTO bad (id) VALUES (1);' },
    ]);
    store.failOnSql = 'INSERT INTO bad';

    await expect(runner.seed()).rejects.toBeInstanceOf(SeedExecutionError);
    expect(store.executed).toEqual(['INSERT INTO ok (id) VALUES (1);']);
  });

  it('дубликат имени сида — DuplicateMigrationError', async () => {
    const store = new FakeStore();
    const runner = createRunner(store, MIGRATIONS, [
      { name: 'seed', sql: 'SELECT 1;' },
      { name: 'seed', sql: 'SELECT 2;' },
    ]);

    await expect(runner.seed()).rejects.toBeInstanceOf(DuplicateMigrationError);
  });
});
