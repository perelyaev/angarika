import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCli } from '../src/run.js';
import { CliError } from '../src/errors.js';

const tempDirs: string[] = [];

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
