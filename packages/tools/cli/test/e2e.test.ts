import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTempDir, removeTempDirs, writeFakeApp, writeMjsConfig } from './helpers.js';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(PACKAGE_DIR, 'dist', 'bin.js');
const CLI_VERSION = (
  JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string }
).version;

interface BinResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runBin(cwd: string, args: readonly string[]): BinResult {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NO_COLOR: '1' },
  });

  if (result.error !== undefined) throw result.error;

  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

beforeAll(() => {
  const tsc = join(PACKAGE_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tsc, '-p', 'tsconfig.build.json'], {
    cwd: PACKAGE_DIR,
    stdio: 'pipe',
    timeout: 120_000,
  });
}, 180_000);

afterEach(removeTempDirs);

afterAll(removeTempDirs);

describe('e2e: реальный bin', () => {
  it('help — exit 0 и список команд', () => {
    const directory = PACKAGE_DIR;
    const result = runBin(directory, ['help']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`angarika ${CLI_VERSION}`);
    expect(result.stdout).toContain('route:list');
    expect(result.stdout).toContain('doctor');
    expect(result.stderr).toBe('');
  });

  it('about --json — контракт 1 и версия 1.0.0', () => {
    const directory = PACKAGE_DIR;
    const result = runBin(directory, ['about', '--json']);
    const payload = JSON.parse(result.stdout) as {
      name: string;
      version: string;
      contractVersion: number;
      node: { version: string };
    };

    expect(result.code).toBe(0);
    expect(payload.name).toBe('@angarika/cli');
    expect(payload.version).toBe(CLI_VERSION);
    expect(payload.contractVersion).toBe(1);
    expect(payload.node.version.startsWith('v')).toBe(true);
  });

  it('неизвестная команда — exit 2', () => {
    const directory = PACKAGE_DIR;
    const result = runBin(directory, ['nope']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неизвестная команда');
  });

  it('route:list в проекте — таблица из IR без сервера', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeMjsConfig(directory);

    const result = runBin(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('METHOD');
    expect(result.stdout).toContain('GET');
    expect(result.stdout).toContain('/health');
    expect(result.stderr).toBe('');
  });

  it('route:list вне конфига — exit 3', async () => {
    const directory = await createTempDir();
    const result = runBin(directory, ['route:list']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika-конфиг не найден');
  });

  it('make:route через реальный bin', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeMjsConfig(directory);

    const result = runBin(directory, ['make:route', 'E2E Check']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('created src/routes/e2e-check.ts');
  });
});
