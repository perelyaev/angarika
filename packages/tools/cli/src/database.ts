import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { CliError, ConfigNotFoundError, ExitCode, errorMessage } from './errors.js';
import { directoryExists } from './project.js';
import { importPackageModule, locateProjectPackage } from './packages.js';
import type { AngarikaConfig, LoadedConfig } from './types.js';
import type { Migration, MigrationStore, Seed } from '@angarika/migrations';

/** Публичная поверхность пакета миграций, которую CLI использует. */
export type MigrationsModule = typeof import('@angarika/migrations');

/** Публичная поверхность SQLite-адаптера: фабрика стора миграций. */
export type StorageSqliteModule = typeof import('@angarika/storage-sqlite');

export const MIGRATIONS_PACKAGE = '@angarika/migrations';
export const SQLITE_PACKAGE = '@angarika/storage-sqlite';

/** Env-переменные: те же настройки, что и `database` в конфиге. */
export const DATABASE_ENV = {
  driver: 'ANGARIKA_DATABASE_DRIVER',
  filename: 'ANGARIKA_DATABASE_FILENAME',
  migrations: 'ANGARIKA_MIGRATIONS_DIR',
  seeds: 'ANGARIKA_SEEDS_DIR',
} as const;

interface DriverSpec {
  readonly packageName: string;
  readonly exportName: 'createSqliteMigrationStore';
}

/** Поддерживаемые драйверы MVP. Новый драйвер = запись здесь + пакет. */
export const DATABASE_DRIVERS: Readonly<Record<string, DriverSpec>> = {
  sqlite: { packageName: SQLITE_PACKAGE, exportName: 'createSqliteMigrationStore' },
};

export interface DatabaseSettings {
  readonly driver: string;
  /** Абсолютный путь к файлу SQLite либо `:memory:`. */
  readonly filename: string;
  readonly migrationsDirs: readonly string[];
  readonly seedsDirs: readonly string[];
  readonly busyTimeoutMs: number | undefined;
}

type ConfigDatabase = NonNullable<AngarikaConfig['database']>;

function trimToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value;
}

function resolvePath(baseDir: string, path: string): string {
  if (path === ':memory:' || isAbsolute(path)) return path;
  return resolve(baseDir, path);
}

interface PathListSource {
  readonly value: string | readonly string[] | undefined;
  /** База: каталог конфига для config, cwd для env. */
  readonly baseDir: string;
}

function pathList(source: PathListSource): readonly string[] {
  const { value } = source;
  if (value === undefined) return [];

  const items = typeof value === 'string' ? [value] : value;
  return items.map((item) => resolvePath(source.baseDir, item));
}

function configPathList(
  database: ConfigDatabase | undefined,
  key: 'migrations' | 'seeds',
  fallback: string,
  baseDir: string,
): readonly string[] {
  return pathList({ value: database?.[key] ?? fallback, baseDir });
}

function envPathList(value: string | undefined, baseDir: string): readonly string[] | null {
  const trimmed = trimToUndefined(value);

  return trimmed === undefined ? null : pathList({ value: trimmed, baseDir });
}

function settingsError(label: string, message: string): ConfigNotFoundError {
  return new ConfigNotFoundError(`${label}: ${message}`);
}

/**
 * Настройки БД: `database` из конфига, env — фолбэк. Конфиг важнее env,
 * относительные пути конфига считаются от каталога конфига, env — от cwd.
 * Любая нехватка — exit 3 с действием, а не «нет БД» в рантайме.
 */
export function resolveDatabaseSettings(
  loaded: LoadedConfig,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  label: string,
): DatabaseSettings {
  const config = loaded.dir;
  const database = loaded.config.database;
  const driver = trimToUndefined(database?.driver) ?? trimToUndefined(env[DATABASE_ENV.driver]);

  if (driver === undefined) {
    throw settingsError(
      label,
      'БД не настроена: добавьте в angarika.config.ts database: { driver: "sqlite", ' +
        'filename: "./data/app.sqlite" } (или env ANGARIKA_DATABASE_DRIVER/ANGARIKA_DATABASE_FILENAME).',
    );
  }

  if (DATABASE_DRIVERS[driver] === undefined) {
    throw settingsError(
      label,
      `драйвер "${driver}" не поддерживается. Доступен: sqlite ` +
        `(${SQLITE_PACKAGE}); неизвестный драйвер — это отсутствующая зависимость проекта.`,
    );
  }

  const filename =
    trimToUndefined(database?.filename) ?? trimToUndefined(env[DATABASE_ENV.filename]);

  if (filename === undefined) {
    throw settingsError(
      label,
      'не указан файл SQLite: database.filename в angarika.config.ts ' +
        '(например "./data/app.sqlite") или ANGARIKA_DATABASE_FILENAME.',
    );
  }

  const configMigrations = configPathList(database, 'migrations', 'migrations', config);
  const configSeeds = configPathList(database, 'seeds', 'seeds', config);

  return {
    driver,
    filename: resolvePath(database?.filename === undefined ? cwd : config, filename),
    migrationsDirs:
      envPathList(env[DATABASE_ENV.migrations], cwd) ??
      // config.database.migrations уже разрешён от каталога конфига; env — от cwd.
      configMigrations,
    seedsDirs: envPathList(env[DATABASE_ENV.seeds], cwd) ?? configSeeds,
    busyTimeoutMs: database?.busyTimeoutMs,
  };
}

/**
 * Проверка каталогов до открытия БД: отсутствующая папка — exit 3, а не
 * пустая история миграций (иначе «всё применено» на опечатке в пути).
 */
export async function requireDirectories(
  dirs: readonly string[],
  field: 'migrations' | 'seeds',
  label: string,
): Promise<void> {
  const missing: string[] = [];

  for (const dir of dirs) {
    if (!(await directoryExists(dir))) missing.push(dir);
  }

  if (missing.length === 0) return;

  throw new ConfigNotFoundError(
    `${label}: каталог ${field === 'migrations' ? 'миграций' : 'сидов'} не найден: ` +
      `${missing.join(', ')}. Создайте его с ${field === 'migrations' ? '*.up.sql' : '*.sql'} ` +
      `или укажите database.${field} в angarika.config.ts.`,
  );
}

async function loadProjectModule<T>(
  fromDirs: readonly string[],
  packageName: string,
  label: string,
  requiredExports: readonly string[],
): Promise<T> {
  const location = await locateProjectPackage(fromDirs, packageName);

  if (location === null) {
    throw new ConfigNotFoundError(
      `${label}: пакет ${packageName} не найден в проекте. Установите его: npm i ${packageName}`,
    );
  }

  const imported = await importPackageModule(location.entries);
  if (imported.module === null) {
    throw new ConfigNotFoundError(
      `${label}: не удалось загрузить ${packageName}` +
        (imported.error === null ? '' : `: ${imported.error}`),
    );
  }

  for (const name of requiredExports) {
    if (typeof imported.module[name] !== 'function') {
      throw new ConfigNotFoundError(
        `${label}: ${packageName} не экспортирует ${name}. Проверьте версию пакета.`,
      );
    }
  }

  return imported.module as unknown as T;
}

/** Пакет миграций из зависимостей проекта; отсутствие — exit 3. */
export function loadMigrationsPackage(
  fromDirs: readonly string[],
  label: string,
): Promise<MigrationsModule> {
  return loadProjectModule<MigrationsModule>(fromDirs, MIGRATIONS_PACKAGE, label, [
    'MigrationRunner',
    'discoverMigrations',
    'discoverSeeds',
  ]);
}

/** Пакет драйвера из зависимостей проекта; отсутствие — exit 3. */
export function loadDriverPackage(
  settings: DatabaseSettings,
  fromDirs: readonly string[],
  label: string,
): Promise<StorageSqliteModule> {
  const spec = DATABASE_DRIVERS[settings.driver];
  if (spec === undefined) {
    throw settingsError(label, `драйвер "${settings.driver}" не поддерживается`);
  }

  return loadProjectModule<StorageSqliteModule>(fromDirs, spec.packageName, label, [
    spec.exportName,
  ]);
}

/** Загруженные определения: миграции в порядке каталогов, сиды аналогично. */
export interface DiscoveredDefinitions {
  readonly migrations: readonly Migration[];
  readonly seeds: readonly Seed[];
}

export async function discoverDefinitions(
  migrationsPackage: MigrationsModule,
  settings: DatabaseSettings,
  options: { readonly withMigrations: boolean; readonly withSeeds: boolean },
): Promise<DiscoveredDefinitions> {
  const migrations: Migration[] = [];

  if (options.withMigrations) {
    for (const dir of settings.migrationsDirs) {
      migrations.push(...(await migrationsPackage.discoverMigrations(dir)));
    }
  }

  const seeds: Seed[] = [];
  if (options.withSeeds) {
    for (const dir of settings.seedsDirs) {
      seeds.push(...(await migrationsPackage.discoverSeeds(dir)));
    }
  }

  return { migrations, seeds };
}

/** Каталог файла БД создаётся только на записи: migrate ожидает новый проект. */
export async function ensureDatabaseDirectory(filename: string, label: string): Promise<void> {
  if (filename === ':memory:') return;

  try {
    await mkdir(dirname(filename), { recursive: true });
  } catch (error) {
    throw new CliError(
      `${label}: не удалось создать каталог для ${filename}: ${errorMessage(error)}`,
      ExitCode.Error,
    );
  }
}

/** Открытый стор и его закрытие: CLI обязан закрыть файл даже на ошибке. */
export interface StoreHandle {
  readonly store: MigrationStore;
  close(): void;
}

export function openMigrationStore(
  driverPackage: StorageSqliteModule,
  settings: DatabaseSettings,
  readOnly: boolean,
  label: string,
): StoreHandle {
  let store: ReturnType<StorageSqliteModule['createSqliteMigrationStore']>;

  try {
    store = driverPackage.createSqliteMigrationStore({
      path: settings.filename,
      readOnly,
      ...(settings.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: settings.busyTimeoutMs }),
    });
  } catch (error) {
    throw new CliError(
      `${label}: не удалось открыть SQLite ${settings.filename}: ${errorMessage(error)}`,
      ExitCode.Error,
    );
  }

  return {
    store,
    close: (): void => {
      store.close();
    },
  };
}
