import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCli } from '../src/run.js';
import { CliError } from '../src/errors.js';

const tempDirs: string[] = [];

export const CLI_PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
export const CLI_BIN = join(CLI_PACKAGE_DIR, 'dist', 'bin.js');
/** Пакеты backend-монорепы: фикстуры db:* ссылаются на их собранный dist. */
export const BACKEND_PACKAGES_DIR = fileURLToPath(new URL('../../../backend/', import.meta.url));

export interface BinResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunBinOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

/** Запуск собранного bin (e2e): только реальный процесс, без импортов src. */
export function runBin(
  cwd: string,
  args: readonly string[],
  options: RunBinOptions = {},
): BinResult {
  const result = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, NO_COLOR: '1', ...(options.env ?? {}) },
  });

  if (result.error !== undefined) throw result.error;

  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

export interface CliRunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunCliInOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Временный каталог с автоматической уборкой через removeTempDirs(). */
export async function createTempDir(prefix = 'angarika-cli-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(directory);
  return directory;
}

export async function removeTempDirs(): Promise<void> {
  await Promise.all(tempDirs.map((directory) => rm(directory, { recursive: true, force: true })));
  tempDirs.length = 0;
}

export async function writeFileIn(
  directory: string,
  relativePath: string,
  content: string,
): Promise<string> {
  const path = join(directory, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
  return path;
}

export async function readFileIn(directory: string, relativePath: string): Promise<string> {
  return readFile(join(directory, relativePath), 'utf8');
}

export async function pathExists(directory: string, relativePath: string): Promise<boolean> {
  try {
    await readFile(join(directory, relativePath));
    return true;
  } catch {
    return false;
  }
}

/** Запуск runCli с перехватом потоков: тестируем коды и данные, не процесс. */
export async function runIn(
  cwd: string,
  argv: readonly string[],
  options: RunCliInOptions = {},
): Promise<CliRunResult> {
  let stdout = '';
  let stderr = '';

  const code = await runCli(argv, {
    cwd,
    color: false,
    out: (text: string): void => {
      stdout += text;
    },
    err: (text: string): void => {
      stderr += text;
    },
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  return { code, stdout, stderr };
}

/** Ожидание синхронной CliError с конкретным кодом выхода. */
export function expectCliError(run: () => unknown, code: number): void {
  try {
    run();
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (error.code !== code) {
      throw new Error(
        `ожидался код ${String(code)}, получен ${String(error.code)}: ${error.message}`,
        { cause: error },
      );
    }
    return;
  }

  throw new Error('ожидалась CliError, вызов завершился успешно');
}

export const FAKE_APP = `
export function createApp() {
  return {
    routes() {
      return [
        { method: 'GET', path: '/health' },
        {
          method: 'POST',
          path: '/users',
          description: 'create user',
          guards: [{ name: 'auth' }],
        },
      ];
    },
  };
}
`;

export const FAKE_WS_APP = `
export function createApp() {
  return {
    routes() {
      return [{ method: 'WS', path: '/ws' }];
    },
    hasWebSocketRoutes() {
      return true;
    },
  };
}
`;

export async function writeFakeApp(directory: string, body = FAKE_APP): Promise<void> {
  await writeFileIn(directory, 'src/app.mjs', body);
}

export async function writeMjsConfig(
  directory: string,
  app = './src/app.mjs',
  extra = '',
): Promise<void> {
  await writeFileIn(
    directory,
    'angarika.config.mjs',
    `export default { app: '${app}'${extra} };\n`,
  );
}

export async function writeHealthyProject(directory: string): Promise<void> {
  await writeFakeApp(directory);
  await writeMjsConfig(directory);
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify(
      {
        name: 'fixture-app',
        private: true,
        type: 'module',
        engines: { node: '>=24' },
        dependencies: {
          '@angarika/core': '^1.0.1',
          '@angarika/node': '^1.0.1',
        },
        scripts: { dev: 'node src/server.mjs' },
      },
      null,
      2,
    ),
  );
  await writeFileIn(
    directory,
    'tsconfig.json',
    JSON.stringify({ compilerOptions: { strict: true } }, null, 2),
  );
}

/** Фикстура пакета в node_modules проекта: резолв идёт через createRequire. */
export async function writeFixturePackage(
  projectDir: string,
  packageName: string,
  files: Readonly<Record<string, string>>,
  version = '9.9.9',
): Promise<void> {
  const packageDir = join(projectDir, 'node_modules', ...packageName.split('/'));

  await writeFileIn(
    packageDir,
    'package.json',
    JSON.stringify({ name: packageName, version, type: 'module', main: 'index.mjs' }, null, 2),
  );

  for (const [name, content] of Object.entries(files)) {
    await writeFileIn(packageDir, name, content);
  }
}

export const FIXTURE_CLIENT = `
export function generateClient(routes) {
  return {
    'client.ts': '// client: ' + routes.length + ' routes\\n',
    'types.ts': '// types\\n',
    'errors.ts': '// errors\\n',
  };
}
`;

export const FIXTURE_OPENAPI = `
export function generateOpenApi(routes, options) {
  const converted = routes
    .filter((route) => route.schemas?.body !== undefined)
    .map((route) => options.toJsonSchema(route.schemas.body));

  return {
    openapi: '3.1.0',
    info: options.info,
    paths: Object.fromEntries(routes.map((route) => [route.path, { method: route.method }])),
    converted,
  };
}
`;

export const FIXTURE_MCP = `
export function generateTools(routes, options) {
  return routes.map((route) => ({
    name: route.method + ' ' + route.path,
    mutations: options.mutations,
  }));
}
`;

export const FIXTURE_ZOD = `
exports.toJSONSchema = (schema) => ({ type: 'object', convertedFrom: schema.marker ?? null });
`;

/** Приложение с одной схемой: конвертер нужен только для неё. */
export const FAKE_APP_WITH_SCHEMA = `
export function createApp() {
  return {
    routes() {
      return [
        {
          method: 'POST',
          path: '/users',
          schemas: { body: { marker: 'users-body' } },
          description: 'create user',
        },
        { method: 'GET', path: '/health' },
      ];
    },
  };
}
`;

/** Проект с фикстурами генераторов; zod не установлен. */
export async function writeGeneratorProject(
  directory: string,
  options: { readonly withSchema?: boolean } = {},
): Promise<void> {
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify(
      { name: 'generated-app', version: '2.3.4', private: true, type: 'module' },
      null,
      2,
    ),
  );
  await writeFileIn(
    directory,
    'src/app.mjs',
    options.withSchema === true ? FAKE_APP_WITH_SCHEMA : FAKE_APP,
  );
  await writeMjsConfig(directory);

  await writeFixturePackage(directory, '@angarika/client-generator', {
    'index.mjs': FIXTURE_CLIENT,
  });
  await writeFixturePackage(directory, '@angarika/openapi', {
    'index.mjs': FIXTURE_OPENAPI,
  });
  await writeFixturePackage(directory, '@angarika/mcp', {
    'index.mjs': FIXTURE_MCP,
  });
}

// --- db:*: фикстуры проекта с миграциями и SQLite ---------------------------

/** Пакеты монорепы, на собранный dist которых ссылаются db-фикстуры. */
const WORKSPACE_PACKAGES: Readonly<Record<string, string>> = {
  '@angarika/migrations': 'migrations',
  '@angarika/storage-sqlite': 'storage-sqlite',
};

/**
 * Пакет-обёртка в node_modules проекта: `export *` из реального dist пакета.
 * Так e2e проверяет настоящий SQLite-драйвер, не копируя код в фикстуру.
 */
export async function writeWorkspacePackage(
  projectDir: string,
  packageName: string,
): Promise<void> {
  const folder = WORKSPACE_PACKAGES[packageName];
  if (folder === undefined) throw new Error(`неизвестный workspace-пакет: ${packageName}`);

  const distIndex = join(BACKEND_PACKAGES_DIR, folder, 'dist', 'index.js');
  await writeFixturePackage(projectDir, packageName, {
    'index.mjs': `export * from ${JSON.stringify(pathToFileURL(distIndex).href)};\n`,
  });
}

export const DB_MIGRATIONS: Readonly<Record<string, string>> = {
  '001_users.up.sql': 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL);\n',
  '001_users.down.sql': 'DROP TABLE users;\n',
  '002_posts.up.sql': 'CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);\n',
  '002_posts.down.sql': 'DROP TABLE posts;\n',
};

export const DB_SEEDS: Readonly<Record<string, string>> = {
  '001_users.sql': "INSERT INTO users (id, email) VALUES (1, 'a@b.c');\n",
  '002_posts.sql': 'INSERT INTO posts (id, user_id) VALUES (1, 1);\n',
};

export interface DbProjectOptions {
  readonly migrations?: Readonly<Record<string, string>>;
  readonly seeds?: Readonly<Record<string, string>>;
  /** JS-объект для database; null — конфиг без database (проверка exit 3). */
  readonly database?: string | null;
  /** false — не линковать пакеты (проверка «драйвер не установлен»). */
  readonly packages?: boolean;
}

export const DEFAULT_DATABASE_CONFIG =
  "{ driver: 'sqlite', filename: './data/app.sqlite', migrations: 'migrations', seeds: 'seeds' }";

/** Проект с миграциями, сидами, конфигом и SQLite-пакетами в node_modules. */
export async function writeDbProject(
  directory: string,
  options: DbProjectOptions = {},
): Promise<void> {
  const migrations = options.migrations ?? DB_MIGRATIONS;
  const seeds = options.seeds ?? DB_SEEDS;
  const database = options.database === undefined ? DEFAULT_DATABASE_CONFIG : options.database;

  await writeFakeApp(directory);
  await writeFileIn(
    directory,
    'angarika.config.mjs',
    database === null
      ? "export default { app: './src/app.mjs' };\n"
      : `export default { app: './src/app.mjs', database: ${database} };\n`,
  );

  for (const [name, content] of Object.entries(migrations)) {
    await writeFileIn(directory, join('migrations', name), content);
  }
  for (const [name, content] of Object.entries(seeds)) {
    await writeFileIn(directory, join('seeds', name), content);
  }

  if (options.packages !== false) {
    await writeWorkspacePackage(directory, '@angarika/migrations');
    await writeWorkspacePackage(directory, '@angarika/storage-sqlite');
  } else {
    // Каталоги нужны всегда: без пакетов ошибка должна быть про пакет.
    await writeFileIn(directory, join('migrations', '.keep'), '');
    await writeFileIn(directory, join('seeds', '.keep'), '');
  }
}

export function dbFile(directory: string): string {
  return join(directory, 'data', 'app.sqlite');
}

/** Миграционная таблица или значение из рабочей БД теста (read-only). */
export function readSqlite<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });

  try {
    return read(db);
  } finally {
    db.close();
  }
}

// --- dev --web: fake package manager и ожидание процессов ------------------

const FAKE_PACKAGE_MANAGER_RUNNER = `
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const isWeb = args.includes('--prefix') || args.includes('--dir') || args.includes('--cwd');
const role = isWeb ? 'web' : 'backend';
const logDir = process.env.FAKE_LOG ?? '.';
const mode = process.env.FAKE_MODE ?? 'run';

appendFileSync(
  join(logDir, 'calls.log'),
  role + ': ' + args.join(' ') +
    ' | PORT=' + (process.env.PORT ?? '') +
    ' HOST=' + (process.env.HOST ?? '') + '\\n',
);
writeFileSync(join(logDir, role + '.pid'), String(process.pid));

const stop = (signal) => {
  writeFileSync(join(logDir, role + '.' + signal), 'terminated');
  process.exit(0);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));

if (mode === 'crash-backend' && role === 'backend') {
  setTimeout(() => process.exit(7), 1000);
} else if (mode === 'crash-web' && role === 'web') {
  setTimeout(() => process.exit(9), 1000);
}

setInterval(() => {}, 1000);
`;

export interface FakePackageManager {
  /** Каталог с shim `npm`, который нужно поставить первым в PATH. */
  readonly binDir: string;
  /** Куда fake-runner пишет `calls.log` и `<role>.pid`. */
  readonly logDir: string;
}

/**
 * Fake `npm`: позволяет e2e проверить spawn/signals/exit codes без
 * установки реальных зависимостей web/. Пишет args, PID и слушает сигналы.
 */
export async function writeFakePackageManager(projectDir: string): Promise<FakePackageManager> {
  const root = join(projectDir, '.fake');
  const binDir = join(root, 'bin');
  const logDir = join(root, 'log');
  const runnerPath = join(root, 'runner.mjs');

  await writeFileIn(root, 'runner.mjs', FAKE_PACKAGE_MANAGER_RUNNER);
  await mkdir(logDir, { recursive: true });

  if (process.platform === 'win32') {
    await writeFileIn(
      binDir,
      'npm.cmd',
      `@echo off\r\n"${process.execPath}" "${runnerPath}" %*\r\n`,
    );
  } else {
    const shim = await writeFileIn(
      binDir,
      'npm',
      `#!/bin/sh\nexec "${process.execPath}" "${runnerPath}" "$@"\n`,
    );
    await chmod(shim, 0o755);
  }

  return { binDir, logDir };
}

/** PATH с fake-менеджером первым (для spawn/in-process runCli). */
export function pathWithBin(binDir: string): string {
  const delimiter = process.platform === 'win32' ? ';' : ':';
  return `${binDir}${delimiter}${process.env.PATH ?? ''}`;
}

/** Жив ли процесс (для проверки «нет зомби» после выхода CLI). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitFor: таймаут ожидания условия');
    await new Promise<void>((resolveDelay) => {
      setTimeout(resolveDelay, intervalMs);
    });
  }
}
