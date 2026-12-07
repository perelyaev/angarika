import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  createTempDir,
  pathExists,
  readFileIn,
  removeTempDirs,
  runIn,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

async function makeProject(extraConfig = ''): Promise<string> {
  const directory = await createTempDir();
  await writeMjsConfig(directory, './src/app.mjs', extraConfig);
  await writeFileIn(directory, 'src/app.mjs', 'export const app = { routes() { return []; } };\n');
  return directory;
}

describe('make:route', () => {
  it('создаёт docs-роут с kebab-именем и валидным идентификатором', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', 'User Profile']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('created src/routes/user-profile.ts');

    const source = await readFileIn(directory, 'src/routes/user-profile.ts');
    expect(source).toContain('export function registerUserProfileRoute(app: App): App');
    expect(source).toContain("app.get('/user-profile'");
    expect(source).toContain("from '@angarika/core'");
  });

  it('поддерживает --method и --dir', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, [
      'make:route',
      'Create User',
      '--method',
      'post',
      '--dir',
      'custom/routes',
    ]);

    expect(result.code).toBe(0);
    const source = await readFileIn(directory, 'custom/routes/create-user.ts');
    expect(source).toContain("app.post('/create-user'");
  });

  it('берёт каталог из angarika.config', async () => {
    const directory = await makeProject(", routesDir: 'app/routes'");

    const result = await runIn(directory, ['make:route', 'Health Check']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, 'app/routes/health-check.ts')).toBe(true);
  });

  it('не перезаписывает файл без --force', async () => {
    const directory = await makeProject();
    await writeFileIn(directory, 'src/routes/user.ts', 'ORIGINAL\n');

    const result = await runIn(directory, ['make:route', 'user']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--force');
    expect(await readFileIn(directory, 'src/routes/user.ts')).toBe('ORIGINAL\n');
  });

  it('перезаписывает с --force', async () => {
    const directory = await makeProject();
    await writeFileIn(directory, 'src/routes/user.ts', 'ORIGINAL\n');

    const result = await runIn(directory, ['make:route', 'user', '--force']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('overwritten');
    expect(await readFileIn(directory, 'src/routes/user.ts')).toContain('registerUserRoute');
  });

  it('--dry-run ничего не пишет', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', 'Dry Run', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would create src/routes/dry-run.ts');
    expect(await pathExists(directory, 'src/routes/dry-run.ts')).toBe(false);
  });

  it('--dry-run --json — машинный план', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', 'Json Plan', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      dryRun: boolean;
      files: { path: string; action: string }[];
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('make:route');
    expect(payload.dryRun).toBe(true);
    expect(payload.files).toEqual([{ path: 'src/routes/json-plan.ts', action: 'create' }]);
  });

  it('недопустимое имя — exit 2', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', '!!!']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('недопустимое имя');
  });

  it('path traversal в имени не выводит файл за пределы каталога', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', '../../evil']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('src/routes/evil.ts');
    expect(await pathExists(directory, 'src/routes/evil.ts')).toBe(true);
  });

  it('неизвестный метод — exit 2', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:route', 'diag', '--method', 'TRACE']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неподдерживаемый метод');
  });
});

describe('make:middleware', () => {
  it('создаёт middleware с camelCase-именем', async () => {
    const directory = await makeProject();

    const result = await runIn(directory, ['make:middleware', 'Request Log']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('created src/middleware/request-log.ts');

    const source = await readFileIn(directory, 'src/middleware/request-log.ts');
    expect(source).toContain('export const requestLogMiddleware: Middleware');
    expect(source).toContain('return next();');
  });

  it('использует middlewareDir из конфига', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory, './src/app.mjs', ", middlewareDir: 'app/middleware'");
    await writeFileIn(
      directory,
      'src/app.mjs',
      'export const app = { routes() { return []; } };\n',
    );

    const result = await runIn(directory, ['make:middleware', 'auth']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, join('app', 'middleware', 'auth.ts'))).toBe(true);
  });
});
