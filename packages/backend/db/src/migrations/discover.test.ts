import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checksumOf } from './checksum.js';
import { discoverMigrations, discoverSeeds } from './discover.js';
import { MigrationFileError, MigrationNameError } from './errors.js';

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'angarika-migrations-discover-'));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function writeIn(root: string, relativePath: string, content: string): Promise<string> {
  const path = join(root, relativePath);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content, 'utf8');
  return path;
}

describe('discoverMigrations', () => {
  it('читает up/down, сортирует по id и считает checksum', async () => {
    const root = join(directory, 'discover-basic');
    await writeIn(root, '002_posts.up.sql', 'CREATE TABLE posts (id INTEGER);\n');
    await writeIn(root, '002_posts.down.sql', 'DROP TABLE posts;\n');
    await writeIn(root, '001_users.up.sql', 'CREATE TABLE users (id INTEGER);\n');
    await writeIn(root, '001_users.down.sql', 'DROP TABLE users;\n');
    await writeIn(root, 'README.md', 'не миграция');

    const migrations = await discoverMigrations(root);

    expect(migrations.map(({ id }) => id)).toEqual(['001_users', '002_posts']);
    expect(migrations[0]?.up).toContain('CREATE TABLE users');
    expect(migrations[0]?.down).toContain('DROP TABLE users');
    expect(migrations[0]?.checksum).toBe(checksumOf('CREATE TABLE users (id INTEGER);\n'));
    expect(migrations[1]?.down).toBeDefined();
    expect(migrations[1]?.sourcePath?.endsWith('002_posts.up.sql')).toBe(true);
  });

  it('пустой up — MigrationFileError', async () => {
    const root = join(directory, 'discover-empty-up');
    await writeIn(root, '001_empty.up.sql', '  \n\t');

    await expect(discoverMigrations(root)).rejects.toBeInstanceOf(MigrationFileError);
  });

  it('пустой seed — MigrationFileError', async () => {
    const root = join(directory, 'discover-empty-seed');
    await writeIn(root, '001_empty.sql', '\n');

    await expect(discoverSeeds(root)).rejects.toBeInstanceOf(MigrationFileError);
  });

  it('down необязателен', async () => {
    const root = join(directory, 'discover-no-down');
    await writeIn(root, '001_users.up.sql', 'SELECT 1;\n');

    const [migration] = await discoverMigrations(root);

    expect(migration?.down).toBeUndefined();
  });

  it('нет каталога — MigrationFileError', async () => {
    await expect(discoverMigrations(join(directory, 'missing'))).rejects.toBeInstanceOf(
      MigrationFileError,
    );
  });

  it('down без up — MigrationFileError', async () => {
    const root = join(directory, 'discover-orphan-down');
    await writeIn(root, '001_users.down.sql', 'SELECT 1;\n');

    await expect(discoverMigrations(root)).rejects.toBeInstanceOf(MigrationFileError);
  });

  it('недопустимые имена файлов — MigrationNameError', async () => {
    for (const fileName of ['.hidden.up.sql', '001 users.up.sql', 'a..b.up.sql']) {
      const root = join(
        directory,
        `discover-name-${String(fileName.length)}-${String(Date.now())}`,
      );
      await writeIn(root, fileName, 'SELECT 1;\n');

      await expect(discoverMigrations(root)).rejects.toBeInstanceOf(MigrationNameError);
    }
  });

  it('симлинк наружу каталога — MigrationFileError', async (context) => {
    const root = join(directory, 'discover-symlink');
    const outside = join(directory, 'outside.up.sql');
    await writeIn(root, '.keep', '');
    await writeFile(outside, 'SELECT 1;\n', 'utf8');

    try {
      await symlink(outside, join(root, '001_outside.up.sql'));
    } catch {
      context.skip();
      return;
    }

    await expect(discoverMigrations(root)).rejects.toBeInstanceOf(MigrationFileError);
  });
});

describe('discoverSeeds', () => {
  it('читает *.sql по порядку и считает checksum', async () => {
    const root = join(directory, 'seeds-basic');
    await writeIn(root, '002_posts.sql', 'INSERT INTO posts (id) VALUES (1);\n');
    await writeIn(root, '001_users.sql', 'INSERT INTO users (id) VALUES (1);\n');
    await writeIn(root, 'notes.txt', 'не сид');

    const seeds = await discoverSeeds(root);

    expect(seeds.map(({ name }) => name)).toEqual(['001_users', '002_posts']);
    expect(seeds[0]?.checksum).toBe(checksumOf('INSERT INTO users (id) VALUES (1);\n'));
  });

  it('файлы миграций в каталоге сидов — MigrationNameError', async () => {
    const root = join(directory, 'seeds-migration');
    await writeIn(root, '001_users.up.sql', 'SELECT 1;\n');

    await expect(discoverSeeds(root)).rejects.toBeInstanceOf(MigrationNameError);
  });

  it('нет каталога — MigrationFileError', async () => {
    await expect(discoverSeeds(join(directory, 'no-seeds'))).rejects.toBeInstanceOf(
      MigrationFileError,
    );
  });
});
