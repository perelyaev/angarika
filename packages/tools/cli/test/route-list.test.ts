import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  createTempDir,
  removeTempDirs,
  runIn,
  writeFakeApp,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

async function fakeProject(): Promise<string> {
  const directory = await createTempDir();
  await writeFakeApp(directory);
  await writeMjsConfig(directory);
  return directory;
}

describe('route:list', () => {
  it('печатает таблицу IR без запуска сервера', async () => {
    const directory = await fakeProject();

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('METHOD');
    expect(result.stdout).toContain('GET');
    expect(result.stdout).toContain('/health');
    expect(result.stdout).toContain('POST');
    expect(result.stdout).toContain('/users');
    expect(result.stdout).toContain('auth');
    expect(result.stdout).toContain('create user');
    expect(result.stderr).toBe('');
  });

  it('--json отдаёт стабильную структуру', async () => {
    const directory = await fakeProject();

    const result = await runIn(directory, ['route:list', '--json']);
    const payload = JSON.parse(result.stdout) as {
      contractVersion: number;
      count: number;
      routes: { method: string; path: string; guards?: string[]; description?: string }[];
    };

    expect(result.code).toBe(0);
    expect(payload.contractVersion).toBe(1);
    expect(payload.count).toBe(2);
    expect(payload.routes[0]).toEqual({ method: 'GET', path: '/health' });
    expect(payload.routes[1]).toEqual({
      method: 'POST',
      path: '/users',
      guards: ['auth'],
      description: 'create user',
    });
  });

  it('пустой IR — явное сообщение, а не пустая таблица', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(
      directory,
      'export function createApp() {\n  return { routes() { return []; } };\n}\n',
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('маршруты не найдены');
  });

  it('поддерживает app-объект и default-функцию', async () => {
    const asObject = await createTempDir();
    await writeMjsConfig(asObject);
    await writeFakeApp(
      asObject,
      "export const app = { routes() { return [{ method: 'GET', path: '/obj' }]; } };\n",
    );
    expect((await runIn(asObject, ['route:list'])).stdout).toContain('/obj');

    const asDefault = await createTempDir();
    await writeMjsConfig(asDefault);
    await writeFakeApp(
      asDefault,
      'export default function () {\n' +
        "  return { routes() { return [{ method: 'GET', path: '/default' }]; } };\n" +
        '}\n',
    );
    expect((await runIn(asDefault, ['route:list'])).stdout).toContain('/default');
  });

  it('работает с angarika.config.ts', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeFileIn(
      directory,
      'angarika.config.ts',
      "export default { app: './src/app.mjs' };\n",
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });

  it('отказывается импортировать app с top-level listen', async () => {
    const directory = await createTempDir();
    await writeMjsConfig(directory);
    await writeFakeApp(
      directory,
      'const app = { routes() { return []; } };\napp.listen(3000);\nexport { app };\n',
    );

    const result = await runIn(directory, ['route:list']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('верхнем уровне');
    expect(result.stderr).toContain('listen');
    expect(result.stdout).toBe('');
  });

  it('находит конфиг выше cwd', async () => {
    const directory = await createTempDir();
    await writeFakeApp(directory);
    await writeMjsConfig(directory);
    const nested = join(directory, 'src', 'nested');
    await writeFileIn(directory, join('src', 'nested', '.keep'), '');

    const result = await runIn(nested, ['route:list']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('/health');
  });
});
