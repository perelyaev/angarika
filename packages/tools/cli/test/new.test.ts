import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createTempDir, pathExists, readFileIn, removeTempDirs, runIn } from './helpers.js';

afterEach(removeTempDirs);

describe('new', () => {
  it('--dry-run показывает план и ничего не пишет', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['new', 'My App', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would create my-app');
    expect(await pathExists(directory, join('my-app', 'package.json'))).toBe(false);
  });

  it('делегирует createProject и создаёт каркас', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['new', 'My App']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('created my-app');
    expect(result.stdout).toContain('установите зависимости');

    const packageJson = JSON.parse(await readFileIn(directory, join('my-app', 'package.json'))) as {
      name: string;
    };
    expect(packageJson.name).toBe('my-app');
    expect(await pathExists(directory, join('my-app', 'src', 'app.ts'))).toBe(true);
  });

  it('--dir задаёт каталог проекта', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['new', 'My App', '--dir', 'apps/custom']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, join('apps', 'custom', 'package.json'))).toBe(true);
  });

  it('--dry-run --json — машинный план', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['new', 'Json App', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      dryRun: boolean;
      packageName: string;
      target: string;
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('new');
    expect(payload.dryRun).toBe(true);
    expect(payload.packageName).toBe('json-app');
    expect(payload.target).toBe('json-app');
  });

  it('недопустимое имя — exit 2', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['new', '!!!']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('недопустимое имя проекта');
  });
});
