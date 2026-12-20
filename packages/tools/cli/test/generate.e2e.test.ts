import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CLI_PACKAGE_DIR,
  createTempDir,
  pathExists,
  removeTempDirs,
  runBin,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

const BACKEND_DIR = join(CLI_PACKAGE_DIR, '..', '..', 'backend');

const REAL_PACKAGES: Readonly<Record<string, string>> = {
  core: join(BACKEND_DIR, 'core'),
  client: join(BACKEND_DIR, 'client'),
  openapi: join(BACKEND_DIR, 'openapi'),
  mcp: join(BACKEND_DIR, 'mcp'),
};

const REAL_APP = `
import { createApp } from '@angarika/core';

export const app = createApp()
  .get('/health', () => ({ ok: true }))
  .post('/users', { description: 'create user', handler: () => ({ id: 1 }) });
`;

afterEach(removeTempDirs);

afterAll(removeTempDirs);

/** Junction на реальные пакеты монорепы: тот же код, что публикуется. */
async function linkPackage(projectDir: string, packageName: string, target: string): Promise<void> {
  const linkPath = join(projectDir, 'node_modules', ...packageName.split('/'));
  await mkdir(dirname(linkPath), { recursive: true });
  await symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

async function realProject(): Promise<string> {
  const directory = await createTempDir();
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify(
      { name: 'real-generators', version: '3.2.1', private: true, type: 'module' },
      null,
      2,
    ),
  );
  await writeFileIn(directory, 'src/app.mjs', REAL_APP);
  await writeMjsConfig(directory);

  for (const [name, target] of Object.entries(REAL_PACKAGES)) {
    await linkPackage(directory, `@angarika/${name}`, target);
  }

  return directory;
}

interface GenerateReport {
  command: string;
  generator: { package: string; version: string | null };
  out: string;
  mode: string;
  ok: boolean;
  files: { path: string; status: string }[];
}

describe('e2e generate:* с реальными пакетами монорепы', () => {
  it('generate:openapi: JSON-документ из реального IR @angarika/core', async () => {
    const directory = await realProject();

    const result = runBin(directory, ['generate:openapi', '--json']);
    const report = JSON.parse(result.stdout) as GenerateReport;

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(report.generator.package).toBe('@angarika/openapi');
    expect(report.generator.version).toMatch(/^\d+\.\d+\.\d+/u);
    expect(report.files).toEqual([{ path: 'openapi.json', status: 'created' }]);

    const document = JSON.parse(await readFile(join(directory, 'openapi.json'), 'utf8')) as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, Record<string, { operationId: string }>>;
    };

    expect(document.openapi).toBe('3.1.0');
    expect(document.info).toEqual({ title: 'real-generators', version: '3.2.1' });
    expect(document.paths['/health']?.get?.operationId).toBe('get_health');
    expect(document.paths['/users']?.post?.operationId).toBe('post_users');
  });

  it('generate:openapi --check: OK, затем детект расхождения', async () => {
    const directory = await realProject();
    expect(runBin(directory, ['generate:openapi']).code).toBe(0);

    const clean = runBin(directory, ['generate:openapi', '--check']);
    expect(clean.code).toBe(0);
    expect(clean.stdout).toContain('проверка пройдена');

    await writeFileIn(directory, 'openapi.json', '{"tampered":true}\n');
    const changed = runBin(directory, ['generate:openapi', '--check']);

    expect(changed.code).toBe(1);
    expect(changed.stdout).toContain('changed: openapi.json');
    expect(changed.stderr).toContain('проверка не прошла');
  });

  it('generate:client: файлы клиента и повторяемость', async () => {
    const directory = await realProject();

    const result = runBin(directory, ['generate:client']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, 'src/generated/client/client.ts')).toBe(true);
    expect(await pathExists(directory, 'src/generated/client/types.ts')).toBe(true);
    expect(await pathExists(directory, 'src/generated/client/errors.ts')).toBe(true);

    const client = await readFile(join(directory, 'src/generated/client/client.ts'), 'utf8');
    expect(client).toContain('export function createClient');

    const check = runBin(directory, ['generate:client', '--check']);
    expect(check.code).toBe(0);
  });

  it('generate:mcp: только read-инструменты по умолчанию', async () => {
    const directory = await realProject();

    const result = runBin(directory, ['generate:mcp']);

    expect(result.code).toBe(0);
    const tools = JSON.parse(await readFile(join(directory, 'mcp-tools.json'), 'utf8')) as {
      name: string;
      method: string;
      path: string;
      mutating: boolean;
    }[];

    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ method: 'GET', path: '/health', mutating: false });
  });

  it('детерминизм: повторная генерация даёт те же байты', async () => {
    const directory = await realProject();
    runBin(directory, ['generate:openapi']);
    const first = await readFile(join(directory, 'openapi.json'), 'utf8');

    runBin(directory, ['generate:openapi']);
    const second = await readFile(join(directory, 'openapi.json'), 'utf8');

    expect(second).toBe(first);
  });

  it('генератор не установлен — exit 3 с actionable-сообщением', async () => {
    const directory = await createTempDir();
    await writeFileIn(directory, 'src/app.mjs', 'export const app = { routes: () => [] };\n');
    await writeMjsConfig(directory);

    const result = runBin(directory, ['generate:openapi']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('@angarika/openapi');
    expect(result.stderr).toContain('@angarika/openapi');
    expect(result.stderr).toContain('dev-зависимость проекта');
  });
});
