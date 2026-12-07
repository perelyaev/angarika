import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createTempDir, removeTempDirs, runIn, writeFileIn } from './helpers.js';

afterEach(removeTempDirs);

async function scriptProject(scripts: Record<string, string>, main?: string): Promise<string> {
  const directory = await createTempDir();
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify({
      name: 'script-fixture',
      private: true,
      type: 'module',
      scripts,
      ...(main === undefined ? {} : { main }),
    }),
  );
  return directory;
}

describe('dev/build/start', () => {
  it('dev делегируется package manager проекта (pnpm по lockfile)', async () => {
    const directory = await scriptProject({ dev: 'node src/server.mjs' });
    await writeFileIn(directory, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');

    const result = await runIn(directory, ['dev', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would run: pnpm run dev');
    expect(result.stdout).not.toContain('fallback');
  });

  it('без lockfile — npm', async () => {
    const directory = await scriptProject({ dev: 'node src/server.mjs' });

    const result = await runIn(directory, ['dev', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('npm run dev');
  });

  it('build fallback — tsc из node_modules проекта', async () => {
    const directory = await scriptProject({});
    await writeFileIn(directory, 'tsconfig.json', '{"compilerOptions":{"strict":true}}\n');
    await writeFileIn(directory, join('node_modules', 'typescript', 'bin', 'tsc'), '// tsc\n');

    const result = await runIn(directory, ['build', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('fallback');
    expect(result.stdout).toContain('tsc');
    expect(result.stdout).toContain('-p tsconfig.json');
  });

  it('dev fallback — node --watch на src/server.ts', async () => {
    const directory = await scriptProject({});
    await writeFileIn(directory, 'src/server.ts', 'export {};\n');

    const result = await runIn(directory, ['dev', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('--watch');
    expect(result.stdout).toContain('server.ts');
  });

  it('start fallback — main из package.json', async () => {
    const directory = await scriptProject({}, './dist/server.mjs');
    await writeFileIn(directory, 'dist/server.mjs', 'export {};\n');

    const result = await runIn(directory, ['start', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('server.mjs');
  });

  it('build без tsconfig и без script — exit 1', async () => {
    const directory = await scriptProject({});

    const result = await runIn(directory, ['build', '--dry-run']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('tsconfig.json');
  });

  it('start без артефактов — exit 1', async () => {
    const directory = await scriptProject({});

    const result = await runIn(directory, ['start', '--dry-run']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('fallback недоступен');
  });

  it('вне проекта — exit 1', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['dev', '--dry-run']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('package.json не найден');
  });

  it('--json --dry-run отдаёт план в stdout', async () => {
    const directory = await scriptProject({ build: 'tsc -p tsconfig.json' });

    const result = await runIn(directory, ['build', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      fallback: boolean;
      executable: string;
      args: string[];
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('build');
    expect(payload.fallback).toBe(false);
    expect(payload.args).toEqual(['run', 'build']);
  });
});
