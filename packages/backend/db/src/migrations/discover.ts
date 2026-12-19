import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { checksumOf } from './checksum.js';
import { DuplicateMigrationError, MigrationFileError, MigrationNameError } from './errors.js';
import type { Migration, Seed } from './types.js';

const MIGRATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const UP_SUFFIX = '.up.sql';
const DOWN_SUFFIX = '.down.sql';
const SEED_SUFFIX = '.sql';

/** Проверка имени без пути: буквы/цифры/точка/подчёркивание/дефис, без `..`. */
function assertSafeName(name: string, fileName: string): void {
  if (name.includes('..')) {
    throw new MigrationNameError(fileName, 'содержит ".." (path traversal)');
  }

  if (!MIGRATION_ID.test(name)) {
    throw new MigrationNameError(fileName, 'недопустимые символы или имя начинается с точки');
  }
}

function assertInside(directory: string, filePath: string): void {
  if (filePath !== directory && !filePath.startsWith(`${directory}${sep}`)) {
    throw new MigrationFileError(
      `файл ${filePath} находится вне каталога ${directory}: символические ссылки ` +
        'наружу запрещены.',
    );
  }
}

async function readDirectory(directory: string, what: string): Promise<readonly string[]> {
  let entries: readonly string[];

  try {
    entries = await readdir(directory);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationFileError(`${what} не найден или недоступен: ${directory} (${detail})`);
  }

  return entries;
}

async function readSqlFile(root: string, directory: string, fileName: string): Promise<string> {
  const path = join(directory, fileName);

  let resolved: string;
  let fileStat: Awaited<ReturnType<typeof stat>>;

  try {
    resolved = await realpath(path);
    fileStat = await stat(resolved);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationFileError(`не удалось прочитать ${path}: ${detail}`);
  }

  assertInside(root, resolved);

  if (!fileStat.isFile()) {
    throw new MigrationFileError(`${path}: ожидается обычный файл, а не каталог`);
  }

  try {
    return await readFile(resolved, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationFileError(`не удалось прочитать ${path}: ${detail}`);
  }
}

interface MigrationFiles {
  readonly up: Map<string, string>;
  readonly down: Map<string, string>;
}

function collectMigrationFiles(entries: readonly string[]): MigrationFiles {
  const up = new Map<string, string>();
  const down = new Map<string, string>();

  for (const fileName of entries) {
    const isUp = fileName.endsWith(UP_SUFFIX);
    const isDown = fileName.endsWith(DOWN_SUFFIX);
    if (!isUp && !isDown) continue;

    const id = fileName.slice(0, isUp ? -UP_SUFFIX.length : -DOWN_SUFFIX.length);
    assertSafeName(id, fileName);

    const target = isUp ? up : down;
    if (target.has(id)) {
      throw new DuplicateMigrationError(id);
    }

    target.set(id, fileName);
  }

  return { up, down };
}

/**
 * Загрузка миграций из каталога: `*.up.sql` обязательны, `*.down.sql` — пара
 * для отката. Возвращает миграции в строгом порядке идентификаторов
 * (лексикографически; договорённость — числовой префикс `001_`, `002_`).
 */
export async function discoverMigrations(directory: string): Promise<readonly Migration[]> {
  const root = await realpath(directory).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationFileError(`каталог миграций не найден: ${directory} (${detail})`);
  });

  const entries = await readDirectory(directory, 'каталог миграций');
  const { up, down } = collectMigrationFiles(entries);

  for (const [id, fileName] of down) {
    if (!up.has(id)) {
      throw new MigrationFileError(
        `down-файл ${fileName} без up-файла: создайте ${id}.up.sql или удалите ${fileName}`,
      );
    }
  }

  const migrations: Migration[] = [];

  for (const id of [...up.keys()].sort()) {
    const upFileName = up.get(id);
    if (upFileName === undefined) continue;

    const upSql = await readSqlFile(root, directory, upFileName);
    if (upSql.trim() === '') {
      throw new MigrationFileError(`up-файл ${upFileName} пуст: миграция должна содержать SQL`);
    }

    const downFileName = down.get(id);
    const downSql =
      downFileName === undefined ? null : await readSqlFile(root, directory, downFileName);

    migrations.push({
      id,
      up: upSql,
      ...(downSql === null ? {} : { down: downSql }),
      checksum: checksumOf(upSql),
      sourcePath: join(directory, upFileName),
    });
  }

  return migrations;
}

/**
 * Загрузка сидов из каталога: `*.sql` в лексикографическом порядке.
 * Файлы миграций (`*.up.sql`/`*.down.sql`) здесь запрещены, чтобы каталоги
 * нельзя было перепутать молча.
 */
export async function discoverSeeds(directory: string): Promise<readonly Seed[]> {
  const root = await realpath(directory).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new MigrationFileError(`каталог сидов не найден: ${directory} (${detail})`);
  });

  const entries = await readDirectory(directory, 'каталог сидов');
  const seeds: Seed[] = [];

  for (const fileName of [...entries].sort()) {
    if (!fileName.endsWith(SEED_SUFFIX)) continue;

    if (fileName.endsWith(UP_SUFFIX) || fileName.endsWith(DOWN_SUFFIX)) {
      throw new MigrationNameError(fileName, 'сид не может иметь суффикс миграции');
    }

    const name = fileName.slice(0, -SEED_SUFFIX.length);
    assertSafeName(name, fileName);

    const sql = await readSqlFile(root, directory, fileName);
    if (sql.trim() === '') {
      throw new MigrationFileError(`seed-файл ${fileName} пуст: сид должен содержать SQL`);
    }

    seeds.push({ name, sql, checksum: checksumOf(sql), sourcePath: join(directory, fileName) });
  }

  return seeds;
}
