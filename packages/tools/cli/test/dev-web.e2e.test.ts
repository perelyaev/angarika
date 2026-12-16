import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CLI_BIN,
  createTempDir,
  isProcessAlive,
  pathWithBin,
  removeTempDirs,
  runBin,
  waitFor,
  writeFakePackageManager,
  writeFileIn,
  type FakePackageManager,
} from './helpers.js';

afterEach(removeTempDirs);
afterAll(removeTempDirs);

async function devProject(): Promise<string> {
  const directory = await createTempDir();
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify(
      {
        name: 'dev-web-app',
        private: true,
        type: 'module',
        scripts: { dev: 'node server.mjs' },
      },
      null,
      2,
    ),
  );
  await writeFileIn(
    directory,
    'web/package.json',
    JSON.stringify(
      { name: 'dev-web-app-web', private: true, type: 'module', scripts: { dev: 'vite' } },
      null,
      2,
    ),
  );
  return directory;
}

interface SpawnedCli {
  readonly child: ChildProcess;
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  output(): { stdout: string; stderr: string };
}

function spawnCli(
  cwd: string,
  args: readonly string[],
  fake: FakePackageManager,
  mode: string,
): SpawnedCli {
  let stdout = '';
  let stderr = '';

  const child = spawn(process.execPath, [CLI_BIN, ...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NO_COLOR: '1',
      PATH: pathWithBin(fake.binDir),
      FAKE_LOG: fake.logDir,
      FAKE_MODE: mode,
    },
  });

  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveClose) => {
      child.once('close', (code, signal) => {
        resolveClose({ code, signal: signal ?? null });
      });
    },
  );

  return { child, closed, output: () => ({ stdout, stderr }) };
}

async function readPid(logDir: string, role: 'backend' | 'web'): Promise<number> {
  return Number(await readFile(join(logDir, `${role}.pid`), 'utf8'));
}

describe('e2e dev --web: реальный bin + fake npm', () => {
  it('падение backend: exit 7, web погашен, PORT/HOST доставлены', async () => {
    const directory = await devProject();
    const fake = await writeFakePackageManager(directory);

    const cli = spawnCli(
      directory,
      ['dev', '--web', '--port', '4111', '--host', '0.0.0.0'],
      fake,
      'crash-backend',
    );
    const closed = await cli.closed;

    expect(closed.code).toBe(7);

    const calls = await readFile(join(fake.logDir, 'calls.log'), 'utf8');
    expect(calls).toContain('backend: run dev | PORT=4111 HOST=0.0.0.0');
    expect(calls).toContain('web: --prefix web run dev');

    const webPid = await readPid(fake.logDir, 'web');
    await waitFor(() => !isProcessAlive(webPid));
  }, 120_000);

  it('падение web: exit 9, backend погашен', async () => {
    const directory = await devProject();
    const fake = await writeFakePackageManager(directory);

    const cli = spawnCli(directory, ['dev', '--web'], fake, 'crash-web');
    const closed = await cli.closed;

    expect(closed.code).toBe(9);

    const backendPid = await readPid(fake.logDir, 'backend');
    await waitFor(() => !isProcessAlive(backendPid));
  });

  it('нет web/ — exit 3 с подсказкой add render', async () => {
    const directory = await createTempDir();
    await writeFileIn(
      directory,
      'package.json',
      JSON.stringify({ name: 'backend-only', private: true, scripts: { dev: 'node server.mjs' } }),
    );

    const result = runBin(directory, ['dev', '--web']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika add render react|vue');
  });

  it.skipIf(process.platform === 'win32')(
    'SIGINT обоим процессам: exit 130 и нет зомби',
    async () => {
      const directory = await devProject();
      const fake = await writeFakePackageManager(directory);

      const cli = spawnCli(directory, ['dev', '--web'], fake, 'run');

      await waitFor(
        () =>
          existsSync(join(fake.logDir, 'backend.pid')) && existsSync(join(fake.logDir, 'web.pid')),
      );

      const backendPid = await readPid(fake.logDir, 'backend');
      const webPid = await readPid(fake.logDir, 'web');

      cli.child.kill('SIGINT');
      const closed = await cli.closed;

      expect(closed.code).toBe(130);
      await waitFor(() => !isProcessAlive(backendPid) && !isProcessAlive(webPid));
      await waitFor(
        () =>
          existsSync(join(fake.logDir, 'backend.SIGINT')) &&
          existsSync(join(fake.logDir, 'web.SIGINT')),
      );
    },
  );

  it.skipIf(process.platform === 'win32')('SIGTERM обоим процессам: exit 130', async () => {
    const directory = await devProject();
    const fake = await writeFakePackageManager(directory);

    const cli = spawnCli(directory, ['dev', '--web'], fake, 'run');

    await waitFor(
      () =>
        existsSync(join(fake.logDir, 'backend.pid')) && existsSync(join(fake.logDir, 'web.pid')),
    );

    const backendPid = await readPid(fake.logDir, 'backend');
    const webPid = await readPid(fake.logDir, 'web');

    cli.child.kill('SIGTERM');
    const closed = await cli.closed;

    expect(closed.code).toBe(130);
    await waitFor(() => !isProcessAlive(backendPid) && !isProcessAlive(webPid));
    await waitFor(
      () =>
        existsSync(join(fake.logDir, 'backend.SIGTERM')) &&
        existsSync(join(fake.logDir, 'web.SIGTERM')),
    );
  });
});
