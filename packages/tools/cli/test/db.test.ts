import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DB_MIGRATIONS,
  DB_SEEDS,
  createTempDir,
  dbFile,
  pathExists,
  readSqlite,
  removeTempDirs,
  runIn,
  writeDbProject,
  writeFileIn,
  type DbProjectOptions,
} from './helpers.js';

afterEach(removeTempDirs);

async function project(options: DbProjectOptions = {}): Promise<string> {
  const directory = await createTempDir('angarika-db-');
  await writeDbProject(directory, options);
  return directory;
}

interface MigrationRow {
  readonly id: string;
  readonly checksum: string;
  readonly appliedAt: string;
  readonly executionMs: number;
}

function migrationRows(path: string): readonly MigrationRow[] {
  return readSqlite(path, (db) =>
    (
      db
        .prepare(
          'SELECT id, checksum, applied_at, execution_ms FROM _angarika_migrations ORDER BY rowid',
        )
        .all() as unknown as readonly Record<string, unknown>[]
    ).map((row) => ({
      id: String(row.id),
      checksum: String(row.checksum),
      appliedAt: String(row.applied_at),
      executionMs: Number(row.execution_ms),
    })),
  );
}

function tableNames(path: string): readonly string[] {
  return readSqlite(path, (db) =>
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as unknown as readonly Record<string, unknown>[]
    ).map((row) => String(row.name)),
  );
}

function rowCount(path: string, table: string): number {
  return readSqlite(path, (db) => {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as
      Record<string, unknown> | undefined;
    return Number(row?.count ?? -1);
  });
}

describe('db:migrate', () => {
  it('применяет все миграции и идемпотентен', async () => {
    const directory = await project();

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('applied 001_users');
    expect(result.stdout).toContain('applied 002_posts');
    expect(result.stdout).toContain('db:migrate: применено 2, пропущено 0, ожидает 0');
    expect(result.stderr).toBe('');

    const file = dbFile(directory);
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(true);
    expect(migrationRows(file).map(({ id }) => id)).toEqual(['001_users', '002_posts']);
    expect(tableNames(file)).toContain('users');
    expect(tableNames(file)).toContain('posts');

    const second = await runIn(directory, ['db:migrate']);

    expect(second.code).toBe(0);
    expect(second.stdout).toContain('применено 0, пропущено 2, ожидает 0');
    expect(migrationRows(file)).toHaveLength(2);
  });

  it('--dry-run не создаёт БД и показывает план', async () => {
    const directory = await project();

    const result = await runIn(directory, ['db:migrate', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would apply 001_users');
    expect(result.stdout).toContain('would apply 002_posts');
    expect(result.stdout).toContain('--dry-run, будет применено 2');
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(false);
  });

  it('--json отдаёт машинный отчёт', async () => {
    const directory = await project();

    const result = await runIn(directory, ['db:migrate', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      driver: string;
      mode: string;
      applied: { id: string; checksum: string; executionMs: number }[];
      skipped: string[];
      pending: string[];
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('db:migrate');
    expect(payload.driver).toBe('sqlite');
    expect(payload.mode).toBe('run');
    expect(payload.applied.map(({ id }) => id)).toEqual(['001_users', '002_posts']);
    expect(payload.applied[0]?.checksum).toMatch(/^[0-9a-f]{64}$/u);
    expect(payload.skipped).toEqual([]);
    expect(payload.pending).toEqual([]);
  });

  it('checksum mismatch: изменённый up-файл — exit 1', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);
    await writeFileIn(
      directory,
      'migrations/001_users.up.sql',
      'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT);\n',
    );

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('изменилась после применения');
    expect(result.stderr).toContain('checksum');
  });

  it('дубликат миграций из двух каталогов — exit 1', async () => {
    const directory = await project({
      database:
        "{ driver: 'sqlite', filename: './data/app.sqlite', migrations: ['migrations', 'migrations'] }",
    });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('объявлены дважды');
  });

  it('падение SQL откатывает транзакцию миграции', async () => {
    const directory = await project({
      migrations: {
        ...DB_MIGRATIONS,
        '002_posts.up.sql':
          'CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);\nSELECT * FROM no_such_table;\n',
      },
    });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('транзакция откатана');

    const file = dbFile(directory);
    expect(migrationRows(file).map(({ id }) => id)).toEqual(['001_users']);
    expect(tableNames(file)).toContain('users');
    expect(tableNames(file)).not.toContain('posts');

    const status = await runIn(directory, ['db:status', '--json']);
    const payload = JSON.parse(status.stdout) as {
      counts: { applied: number; pending: number };
    };
    expect(payload.counts).toEqual({ applied: 1, pending: 1, total: 2 });
  });

  it('нет миграций: пустой каталог — exit 0', async () => {
    const directory = await project({ migrations: { '.keep': '' } });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('миграций нет');
  });
});

describe('db:status', () => {
  it('read-only: не создаёт файл БД, показывает pending', async () => {
    const directory = await project();

    const result = await runIn(directory, ['db:status']);
    const payloadResult = await runIn(directory, ['db:status', '--json']);
    const payload = JSON.parse(payloadResult.stdout) as {
      command: string;
      counts: { applied: number; pending: number; total: number };
      lastAppliedId: string | null;
      migrations: { id: string; status: string }[];
    };

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('001_users');
    expect(result.stdout).toContain('applied 0, pending 2');
    expect(payloadResult.code).toBe(0);
    expect(payload.command).toBe('db:status');
    expect(payload.counts).toEqual({ applied: 0, pending: 2, total: 2 });
    expect(payload.lastAppliedId).toBeNull();
    expect(payload.migrations.map(({ status }) => status)).toEqual(['pending', 'pending']);
    expect(await pathExists(directory, 'data/app.sqlite')).toBe(false);
  });

  it('после migrate показывает applied и ISO-время', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:status', '--json']);
    const payload = JSON.parse(result.stdout) as {
      counts: { applied: number; pending: number; total: number };
      lastAppliedId: string | null;
      migrations: { status: string; appliedAt: string | null; executionMs: number | null }[];
    };

    expect(result.code).toBe(0);
    expect(payload.counts).toEqual({ applied: 2, pending: 0, total: 2 });
    expect(payload.lastAppliedId).toBe('002_posts');
    expect(payload.migrations[0]?.status).toBe('applied');
    expect(payload.migrations[0]?.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(payload.migrations[0]?.executionMs).toBeGreaterThanOrEqual(0);
  });
});

describe('db:rollback', () => {
  it('откатывает один шаг по умолчанию', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:rollback']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('rolled back 002_posts');
    expect(result.stdout).toContain('db:rollback: откачено 1, осталось 1');

    const file = dbFile(directory);
    expect(tableNames(file)).not.toContain('posts');
    expect(migrationRows(file).map(({ id }) => id)).toEqual(['001_users']);
  });

  it('--steps N откатывает N миграций', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:rollback', '--steps', '2', '--json']);
    const payload = JSON.parse(result.stdout) as {
      steps: number;
      rolledBack: { id: string }[];
      remaining: string[];
    };

    expect(result.code).toBe(0);
    expect(payload.steps).toBe(2);
    expect(payload.rolledBack.map(({ id }) => id)).toEqual(['002_posts', '001_users']);
    expect(payload.remaining).toEqual([]);
    expect(tableNames(dbFile(directory))).not.toContain('users');
  });

  it('--dry-run показывает план и не трогает БД', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:rollback', '--steps', '2', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would roll back 002_posts');
    expect(result.stdout).toContain('would roll back 001_users');
    expect(tableNames(dbFile(directory))).toContain('users');
    expect(tableNames(dbFile(directory))).toContain('posts');
  });

  it('нет down-файла — exit 1 с подсказкой', async () => {
    const directory = await project({
      migrations: {
        '001_users.up.sql': 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);\n',
      },
    });
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:rollback']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('нет down-файла');
    expect(result.stderr).toContain('001_users.down.sql');
  });

  it('нечего откатывать — exit 0', async () => {
    const directory = await project();

    const result = await runIn(directory, ['db:rollback']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('откатывать нечего');
  });

  it('невалидный --steps — exit 2', async () => {
    const directory = await project();

    for (const value of ['0', '-1', 'abc', '1.5']) {
      const result = await runIn(directory, ['db:rollback', '--steps', value]);

      expect(result.code).toBe(2);
      expect(result.stderr).toContain('--steps');
    }
  });
});

describe('db:seed', () => {
  it('выполняет все сиды после миграций', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:seed']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('seeded 001_users');
    expect(result.stdout).toContain('seeded 002_posts');
    expect(result.stdout).toContain('выполнено 2 сидов');

    const file = dbFile(directory);
    expect(rowCount(file, 'users')).toBe(1);
    expect(rowCount(file, 'posts')).toBe(1);
  });

  it('--dry-run не выполняет SQL', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:seed', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      mode: string;
      seeds: string[];
      executed: number;
    };

    expect(result.code).toBe(0);
    expect(payload.mode).toBe('dry-run');
    expect(payload.seeds).toEqual(['001_users', '002_posts']);
    expect(payload.executed).toBe(0);
    expect(rowCount(dbFile(directory), 'users')).toBe(0);
  });

  it('падение сида откатывает его транзакцию', async () => {
    const directory = await project({
      seeds: {
        '001_users.sql': DB_SEEDS['001_users.sql'] ?? '',
        '002_bad.sql': 'INSERT INTO no_such_table (id) VALUES (1);\n',
      },
    });
    await runIn(directory, ['db:migrate']);

    const result = await runIn(directory, ['db:seed']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('сид 002_bad не выполнился');
    expect(rowCount(dbFile(directory), 'users')).toBe(1);
  });
});

describe('db:*: exit 3 — конфиг, драйвер, каталоги', () => {
  it('нет database в конфиге', async () => {
    const directory = await project({ database: null });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('БД не настроена');
    expect(result.stderr).toContain('angarika.config.ts');
  });

  it('неизвестный драйвер', async () => {
    const directory = await project({
      database: "{ driver: 'postgres', filename: './data/app.sqlite' }",
    });

    const result = await runIn(directory, ['db:status']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('не поддерживается');
    expect(result.stderr).toContain('sqlite');
  });

  it('нет database.filename', async () => {
    const directory = await project({ database: "{ driver: 'sqlite' }" });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('файл SQLite');
  });

  it('нет каталога миграций', async () => {
    const directory = await project();
    await rm(join(directory, 'migrations'), { recursive: true, force: true });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('каталог миграций не найден');
  });

  it('нет каталога сидов для db:seed', async () => {
    const directory = await project();
    await rm(join(directory, 'seeds'), { recursive: true, force: true });

    const result = await runIn(directory, ['db:seed']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('каталог сидов не найден');
  });

  it('пакеты миграций/драйвера не установлены', async () => {
    const directory = await project({ packages: false });

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/db');
    expect(result.stderr).toContain('Установите его как зависимость проекта');
  });
});

describe('db:*: env-настройки', () => {
  it('filename/driver из env работают без database в конфиге', async () => {
    const directory = await project({ database: null });

    const result = await runIn(directory, ['db:migrate'], {
      env: {
        ANGARIKA_DATABASE_DRIVER: 'sqlite',
        ANGARIKA_DATABASE_FILENAME: join(directory, 'data', 'env.sqlite'),
      },
    });

    expect(result.code).toBe(0);
    expect(await pathExists(directory, 'data/env.sqlite')).toBe(true);
    expect(migrationRows(join(directory, 'data', 'env.sqlite'))).toHaveLength(2);
  });

  it('ANGARIKA_MIGRATIONS_DIR переопределяет каталог', async () => {
    const directory = await project({ database: null });
    await writeFileIn(directory, 'custom/003_tags.up.sql', 'CREATE TABLE tags (id INTEGER);\n');

    const result = await runIn(directory, ['db:migrate', '--json'], {
      env: {
        ANGARIKA_DATABASE_DRIVER: 'sqlite',
        ANGARIKA_DATABASE_FILENAME: join(directory, 'data', 'env.sqlite'),
        ANGARIKA_MIGRATIONS_DIR: join(directory, 'custom'),
      },
    });

    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout) as { applied: { id: string }[] };
    expect(payload.applied.map(({ id }) => id)).toEqual(['003_tags']);
  });
});

describe('db:*: help', () => {
  it('команды зарегистрированы и не planned', async () => {
    const directory = await createTempDir('angarika-db-help-');

    const help = await runIn(directory, ['help']);
    const rollbackHelp = await runIn(directory, ['help', 'db:rollback']);

    for (const name of ['db:migrate', 'db:status', 'db:rollback', 'db:seed']) {
      expect(help.stdout).toContain(name);
    }
    expect(help.stdout).not.toContain('(planned)');
    expect(rollbackHelp.stdout).toContain('--steps');
    expect(rollbackHelp.stdout).toContain('db:rollback');
  });

  it('db:migrate без конфига — exit 3 (discovery как у остальных)', async () => {
    const directory = await createTempDir('angarika-db-noconfig-');

    const result = await runIn(directory, ['db:migrate']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika-конфиг не найден');
  });
});

describe('db:*: JSON-ошибки', () => {
  it('checksum mismatch в --json — JSON в stderr с кодом 1', async () => {
    const directory = await project();
    await runIn(directory, ['db:migrate']);
    await writeFileIn(
      directory,
      'migrations/001_users.up.sql',
      'CREATE TABLE users (id INTEGER PRIMARY KEY);\n',
    );

    const result = await runIn(directory, ['db:migrate', '--json']);
    const payload = JSON.parse(result.stderr) as { error: string; code: number };

    expect(result.code).toBe(1);
    expect(payload.code).toBe(1);
    expect(payload.error).toContain('checksum');
    expect(result.stdout).toBe('');
  });
});
