import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createTempDir,
  isProcessAlive,
  pathWithBin,
  removeTempDirs,
  runIn,
  waitFor,
  writeFakePackageManager,
  writeFileIn,
  type FakePackageManager,
} from './helpers.js';

afterEach(removeTempDirs);

interface DevPlan {
  command: string;
  executable: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  fallback: boolean;
}

interface WebPlanJson {
  command: string;
  mode: string;
  backend: DevPlan;
  web: DevPlan;
}

async function backendProject(scripts: Record<string, string> = { dev: 'node server.mjs' }) {
  const directory = await createTempDir();
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify({ name: 'dev-app', private: true, type: 'module', scripts }, null, 2),
  );
  return directory;
}

async function webProject(webScripts: Record<string, string> = { dev: 'vite' }) {
  const directory = await backendProject();
  await writeFileIn(
    directory,
    'web/package.json',
    JSON.stringify(
      { name: 'dev-app-web', private: true, type: 'module', scripts: webScripts },
      null,
      2,
    ),
  );
  return directory;
}

function parseJson(stdout: string): unknown {
  return JSON.parse(stdout) as unknown;
}

async function readPid(logDir: string, role: 'backend' | 'web'): Promise<number> {
  return Number(await readFile(join(logDir, `${role}.pid`), 'utf8'));
}

/** Временно подменяет PATH и переменные fake-менеджера для in-process runCli. */
async function withFakeEnv<T>(
  fake: FakePackageManager,
  mode: string,
  run: () => Promise<T>,
): Promise<T> {
  const saved = {
    PATH: process.env.PATH,
    FAKE_LOG: process.env.FAKE_LOG,
    FAKE_MODE: process.env.FAKE_MODE,
  };

  process.env.PATH = pathWithBin(fake.binDir);
  process.env.FAKE_LOG = fake.logDir;
  process.env.FAKE_MODE = mode;

  try {
    return await run();
  } finally {
    if (saved.PATH !== undefined) process.env.PATH = saved.PATH;
    if (saved.FAKE_LOG === undefined) delete process.env.FAKE_LOG;
    else process.env.FAKE_LOG = saved.FAKE_LOG;
    if (saved.FAKE_MODE === undefined) delete process.env.FAKE_MODE;
    else process.env.FAKE_MODE = saved.FAKE_MODE;
  }
}

describe('dev --web: аргументы и discovery', () => {
  it('без web/ — exit 3 с подсказкой add render', async () => {
    const directory = await backendProject();

    const result = await runIn(directory, ['dev', '--web']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika add render react|vue');
    expect(result.stdout).toBe('');
  });

  it('web/ без script dev — exit 3 с подсказкой', async () => {
    const directory = await webProject({ build: 'vite build' });

    const result = await runIn(directory, ['dev', '--web']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('script "dev"');
    expect(result.stderr).toContain('angarika add render react|vue');
  });

  it('--web --dry-run --json: backend и web через npm', async () => {
    const directory = await webProject();

    const result = await runIn(directory, ['dev', '--web', '--dry-run', '--json']);
    const plan = parseJson(result.stdout) as WebPlanJson;

    expect(result.code).toBe(0);
    expect(plan.mode).toBe('dry-run');
    expect(plan.backend.executable).toBe('npm');
    expect(plan.backend.args).toEqual(['run', 'dev']);
    expect(plan.web.executable).toBe('npm');
    expect(plan.web.args).toEqual(['--prefix', 'web', 'run', 'dev']);
    expect(plan.web.cwd).toBe(directory);
  });

  it('package manager берётся из lockfile: pnpm и yarn', async () => {
    const pnpmDirectory = await webProject();
    await writeFileIn(pnpmDirectory, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');
    const pnpmPlan = parseJson(
      (await runIn(pnpmDirectory, ['dev', '--web', '--dry-run', '--json'])).stdout,
    ) as WebPlanJson;
    expect(pnpmPlan.web.args).toEqual(['--dir', 'web', 'run', 'dev']);

    const yarnDirectory = await webProject();
    await writeFileIn(yarnDirectory, 'yarn.lock', '# yarn\n');
    const yarnPlan = parseJson(
      (await runIn(yarnDirectory, ['dev', '--web', '--dry-run', '--json'])).stdout,
    ) as WebPlanJson;
    expect(yarnPlan.web.args).toEqual(['--cwd', 'web', 'run', 'dev']);
  });

  it('lockfile внутри web/ важнее корневого', async () => {
    const directory = await webProject();
    await writeFileIn(directory, 'package-lock.json', '{}\n');
    await writeFileIn(directory, 'web/pnpm-lock.yaml', 'lockfileVersion: 9\n');

    const plan = parseJson(
      (await runIn(directory, ['dev', '--web', '--dry-run', '--json'])).stdout,
    ) as WebPlanJson;

    expect(plan.web.args).toEqual(['--dir', 'web', 'run', 'dev']);
  });

  it('--port/--host уходят в env backend, но не web', async () => {
    const directory = await webProject();

    const result = await runIn(directory, [
      'dev',
      '--web',
      '--port',
      '4111',
      '--host',
      '0.0.0.0',
      '--dry-run',
      '--json',
    ]);
    const plan = parseJson(result.stdout) as WebPlanJson;

    expect(result.code).toBe(0);
    expect(plan.backend.env).toEqual({ PORT: '4111', HOST: '0.0.0.0' });
    expect(plan.web.env).toBeUndefined();
  });

  it('без --web поведение прежнее: один backend-план', async () => {
    const directory = await backendProject();

    const result = await runIn(directory, ['dev', '--dry-run', '--json']);
    const plan = parseJson(result.stdout) as DevPlan & { command: string };

    expect(result.code).toBe(0);
    expect(plan.command).toBe('dev');
    expect(plan.args).toEqual(['run', 'dev']);
    expect(plan.executable).toBe('npm');
    expect('web' in plan).toBe(false);
  });

  it('--port работает и без --web', async () => {
    const directory = await backendProject();

    const plan = parseJson(
      (await runIn(directory, ['dev', '--port', '3005', '--dry-run', '--json'])).stdout,
    ) as DevPlan;

    expect(plan.env).toEqual({ PORT: '3005' });
  });

  it('невалидные --port/--host — exit 2', async () => {
    const directory = await webProject();

    for (const argv of [
      ['dev', '--web', '--port', '70000'],
      ['dev', '--web', '--port', 'abc'],
      ['dev', '--web', '--host', ''],
    ]) {
      const result = await runIn(directory, argv);
      expect(result.code, argv.join(' ')).toBe(2);
    }
  });
});

describe('dev --web: процессы и сигналы (in-process)', () => {
  it('падение backend гасит web и возвращает код backend', async () => {
    const directory = await webProject();
    const fake = await writeFakePackageManager(directory);

    const result = await withFakeEnv(fake, 'crash-backend', () =>
      runIn(directory, ['dev', '--web']),
    );

    expect(result.code).toBe(7);

    const calls = await readFile(join(fake.logDir, 'calls.log'), 'utf8');
    expect(calls).toContain('backend: run dev');
    expect(calls).toContain('web: --prefix web run dev');

    const webPid = await readPid(fake.logDir, 'web');
    await waitFor(() => !isProcessAlive(webPid));
  });

  it('SIGTERM-аборт прокидывается обоим, exit 130 и нет зомби', async () => {
    const directory = await webProject();
    const fake = await writeFakePackageManager(directory);
    const controller = new AbortController();

    const result = await withFakeEnv(fake, 'run', async () => {
      const pending = runIn(directory, ['dev', '--web'], { signal: controller.signal });

      await waitFor(
        () =>
          existsSync(join(fake.logDir, 'backend.pid')) && existsSync(join(fake.logDir, 'web.pid')),
      );

      const backendPid = await readPid(fake.logDir, 'backend');
      const webPid = await readPid(fake.logDir, 'web');
      expect(isProcessAlive(backendPid)).toBe(true);
      expect(isProcessAlive(webPid)).toBe(true);

      controller.abort();
      const settled = await pending;

      await waitFor(() => !isProcessAlive(backendPid) && !isProcessAlive(webPid));
      return settled;
    });

    expect(result.code).toBe(130);
  });
});
