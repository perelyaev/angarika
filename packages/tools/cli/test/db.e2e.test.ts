import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  createTempDir,
  dbFile,
  pathExists,
  readSqlite,
  removeTempDirs,
  runBin,
  writeDbProject,
} from './helpers.js';

afterEach(removeTempDirs);

afterAll(removeTempDirs);

function tableNames(path: string): readonly string[] {
  return readSqlite(path, (db) =>
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as unknown as readonly Record<
        string,
        unknown
      >[]
    ).map((row) => String(row.name)),
  );
}

function migrationIds(path: string): readonly string[] {
  return readSqlite(path, (db) =>
    (
      db.prepare('SELECT id FROM _angarika_migrations ORDER BY rowid').all() as unknown as readonly Record<
        string,
        unknown
      >[]
    ).map((row) => String(row.id)),
  );
}

function rowCount(path: string, table: string): number {
  return readSqlite(path, (db) => {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as
      | Record<string, unknown>
      | undefined;
    return Number(row?.count ?? -1);
  });
}

describe('e2e db:*: реальный bin и временная SQLite', () => {
  it('полный цикл: migrate → status → seed → rollback', async () => {
    const directory = await createTempDir('angarika-db-e2e-');
    await writeDbProject(directory);

    const migrate = runBin(directory, ['db:migrate', '--json']);

    expect(migrate.code).toBe(0);
    expect(migrate.stderr).toBe('');

    const migratePayload = JSON.parse(migrate.stdout) as {
      command: string;
      mode: string;
      applied: { id: string }[];
      pending: string[];
    };
    expect(migratePayload.command).toBe('db:migrate');
    expect(migratePayload.mode).toBe('run');
    expect(migratePayload.applied.map(({ id }) => id)).toEqual(['001_users', '002_posts']);
    expect(migratePayload.pending).toEqual([]);

    const file = dbFile(directory);
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(true);
    expect(tableNames(file)).toContain('users');
    expect(tableNames(file)).toContain('posts');
    expect(migrationIds(file)).toEqual(['001_users', '002_posts']);

    const status = runBin(directory, ['db:status', '--json']);
    const statusPayload = JSON.parse(status.stdout) as {
      counts: { applied: number; pending: number; total: number };
      lastAppliedId: string;
    };

    expect(status.code).toBe(0);
    expect(statusPayload.counts).toEqual({ applied: 2, pending: 0, total: 2 });
    expect(statusPayload.lastAppliedId).toBe('002_posts');

    const seed = runBin(directory, ['db:seed']);

    expect(seed.code).toBe(0);
    expect(seed.stdout).toContain('seeded 001_users');
    expect(seed.stdout).toContain('db:seed: выполнено 2 сидов');
    expect(rowCount(file, 'users')).toBe(1);
    expect(rowCount(file, 'posts')).toBe(1);

    const rollback = runBin(directory, ['db:rollback', '--steps', '1']);

    expect(rollback.code).toBe(0);
    expect(rollback.stdout).toContain('rolled back 002_posts');
    expect(rollback.stdout).toContain('db:rollback: откачено 1, осталось 1');
    expect(tableNames(file)).not.toContain('posts');
    expect(migrationIds(file)).toEqual(['001_users']);
  });

  it('status до миграций не создаёт файл БД', async () => {
    const directory = await createTempDir('angarika-db-e2e-status-');
    await writeDbProject(directory);

    const status = runBin(directory, ['db:status']);

    expect(status.code).toBe(0);
    expect(status.stdout).toContain('applied 0, pending 2');
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(false);
  });

  it('dry-run migrate не создаёт файл и показывает план', async () => {
    const directory = await createTempDir('angarika-db-e2e-dry-');
    await writeDbProject(directory);

    const result = runBin(directory, ['db:migrate', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would apply 001_users');
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(false);
  });

  it('падение миграции — exit 1, БД откатывается', async () => {
    const directory = await createTempDir('angarika-db-e2e-fail-');
    await writeDbProject(directory, {
      migrations: {
        '001_users.up.sql': 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);\n',
        '002_broken.up.sql': 'CREATE TABLE broken (id INTEGER);\nSELECT * FROM missing;\n',
      },
    });

    const result = runBin(directory, ['db:migrate']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('транзакция откатана');

    const file = dbFile(directory);
    expect(tableNames(file)).toContain('users');
    expect(tableNames(file)).not.toContain('broken');
    expect(migrationIds(file)).toEqual(['001_users']);
  });

  it('нет конфига — exit 3', async () => {
    const directory = await createTempDir('angarika-db-e2e-noconfig-');

    const result = runBin(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika-конфиг не найден');
  });
});
