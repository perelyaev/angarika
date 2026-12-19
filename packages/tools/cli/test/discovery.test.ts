import { afterEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CONFIG_ENV_VAR,
  discoverConfig,
  loadConfig,
  loadApp,
  PACKAGE_JSON_FIELD,
} from '../src/config.js';
import { CliError, ConfigNotFoundError } from '../src/errors.js';
import {
  createTempDir,
  removeTempDirs,
  writeFakeApp,
  writeFileIn,
  writeMjsConfig,
} from './helpers.js';

afterEach(removeTempDirs);

async function nestedDirectory(root: string, relativePath: string): Promise<string> {
  await writeFileIn(root, join(relativePath, '.keep'), '');
  return join(root, relativePath);
}

describe('discoverConfig', () => {
  it('TS-конфиг с именованным export const config загружается', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'angarika.config.ts', "export const config = { app: './app.ts' };\n");

    const loaded = await loadConfig(await discoverConfig({ cwd: root }));

    expect(loaded.config.app).toBe('./app.ts');
  });

  it('default-объект с собственным полем default не разворачивается', async () => {
    const root = await createTempDir();
    await writeFileIn(
      root,
      'angarika.config.ts',
      "export default { app: './app.ts', default: 'legit-data' };\n",
    );

    const loaded = await loadConfig(await discoverConfig({ cwd: root }));

    expect(loaded.config.app).toBe('./app.ts');
  });

  it('.mjs-конфиг, импортирующий локальный TS, грузится через tsx-fallback', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'app.ts', 'export const app = { routes() { return []; } };\n');
    await writeFileIn(
      root,
      'angarika.config.mjs',
      "import { app } from './app.ts';\nexport default { app: './app.ts' };\n",
    );

    const loaded = await loadConfig(await discoverConfig({ cwd: root }));

    expect(loaded.config.app).toBe('./app.ts');
  });

  it('TS-конфиг с локальным ./x.js → x.ts грузится через tsx, модуль исполняется один раз', async () => {
    const root = await createTempDir();
    await writeFileIn(
      root,
      'dep.ts',
      [
        "const marker = 'from-dep';",
        'globalThis.__angarikaTsxEval = ((globalThis as any).__angarikaTsxEval ?? 0) + 1;',
        'export { marker };',
        '',
      ].join('\n'),
    );
    await writeFileIn(
      root,
      'app.ts',
      [
        "import { marker } from './dep.js';",
        '',
        'export const app = {',
        '  routes() {',
        "    return [{ method: 'GET', path: '/' + marker }];",
        '  },',
        '};',
        '',
      ].join('\n'),
    );
    await writeFileIn(
      root,
      'angarika.config.ts',
      ["import { app } from './app.js';", '', 'export default { app: "./app.ts" };'].join('\n'),
    );

    const location = await discoverConfig({ cwd: root });
    const loaded = await loadConfig(location);
    const app = await loadApp(loaded);

    expect(app.app.routes()).toHaveLength(1);
    expect((globalThis as { __angarikaTsxEval?: number }).__angarikaTsxEval).toBe(1);
  });

  it('падение локального TS-модуля отдаёт настоящую ошибку, а не ERR_MODULE_NOT_FOUND', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'dep.ts', "throw new Error('REAL_DEP_ERROR');\n");
    await writeFileIn(root, 'app.ts', "import './dep.js';\nexport const app = {};\n");
    await writeFileIn(
      root,
      'angarika.config.ts',
      "import { app } from './app.js';\nexport default { app: './app.ts' };\n",
    );

    const location = await discoverConfig({ cwd: root });
    const loaded = await loadConfig(location);
    await expect(loadApp(loaded)).rejects.toThrow(/REAL_DEP_ERROR/u);
  });

  it('находит angarika.config.ts вверх от cwd', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'angarika.config.ts', "export default { app: './src/app.mjs' };\n");
    const cwd = await nestedDirectory(root, join('packages', 'app', 'src'));

    const location = await discoverConfig({ cwd });

    expect(location.kind).toBe('file');
    expect(location.explicit).toBe(false);
    expect(location.path.endsWith('angarika.config.ts')).toBe(true);
  });

  it('порядок предпочтения: ts → mjs → js', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'angarika.config.ts', "export default { app: './ts.mjs' };\n");
    await writeFileIn(root, 'angarika.config.mjs', "export default { app: './mjs.mjs' };\n");
    await writeFileIn(root, 'angarika.config.js', "export default { app: './js.mjs' };\n");

    expect((await discoverConfig({ cwd: root })).path.endsWith('angarika.config.ts')).toBe(true);

    await rm(join(root, 'angarika.config.ts'));
    const location = await discoverConfig({ cwd: root });
    expect(location.path.endsWith('angarika.config.mjs')).toBe(true);
  });

  it('--config имеет приоритет над файлом в проекте', async () => {
    const root = await createTempDir();
    await writeMjsConfig(root, './src/project-app.mjs');
    const explicit = await writeFileIn(
      root,
      'config/explicit.mjs',
      "export default { app: './src/app.mjs' };\n",
    );

    const location = await discoverConfig({ cwd: root, explicitPath: 'config/explicit.mjs' });

    expect(location.explicit).toBe(true);
    expect(location.path).toBe(explicit);
  });

  it('ANGARIKA_CONFIG работает без --config', async () => {
    const root = await createTempDir();
    const configPath = await writeFileIn(
      root,
      'env.config.mjs',
      "export default { app: './src/app.mjs' };\n",
    );

    const location = await discoverConfig({
      cwd: root,
      env: { [CONFIG_ENV_VAR]: configPath },
    });

    expect(location.explicit).toBe(true);
    expect(location.path).toBe(configPath);
  });

  it('не находит конфиг — exit 3', async () => {
    const root = await createTempDir();

    await expect(discoverConfig({ cwd: root })).rejects.toBeInstanceOf(ConfigNotFoundError);
    await expect(discoverConfig({ cwd: root })).rejects.toMatchObject({ code: 3 });
  });

  it('явный --config не существует — exit 3', async () => {
    const root = await createTempDir();

    await expect(
      discoverConfig({ cwd: root, explicitPath: 'missing.config.ts' }),
    ).rejects.toMatchObject({ code: 3 });
  });

  it('package.json поле angarika: строка — путь к конфигу', async () => {
    const root = await createTempDir();
    await writeFileIn(
      root,
      'package.json',
      JSON.stringify({ name: 'fixture', [PACKAGE_JSON_FIELD]: './config/angarika.config.mjs' }),
    );
    await writeFileIn(
      root,
      'config/angarika.config.mjs',
      "export default { app: '../src/app.mjs' };\n",
    );
    await writeFakeApp(root);

    const location = await discoverConfig({ cwd: root });
    expect(location.kind).toBe('package');

    const loaded = await loadConfig(location);
    expect(loaded.kind).toBe('file');
    expect(loaded.config.app).toBe('../src/app.mjs');
    expect(loaded.dir.endsWith('config')).toBe(true);

    const app = await loadApp(loaded);
    expect(app.exportName).toBe('createApp');
    expect(app.app.routes()).toHaveLength(2);
  });

  it('package.json поле angarika: объект — inline-конфиг', async () => {
    const root = await createTempDir();
    await writeFileIn(
      root,
      'package.json',
      JSON.stringify({ name: 'fixture', [PACKAGE_JSON_FIELD]: { app: './src/app.mjs' } }),
    );
    await writeFakeApp(root);

    const location = await discoverConfig({ cwd: root });
    const loaded = await loadConfig(location);

    expect(loaded.kind).toBe('package');
    expect(loaded.config.app).toBe('./src/app.mjs');
    expect((await loadApp(loaded)).app.routes()).toHaveLength(2);
  });

  it('битый конфиг-модуль — CliError exit 1, а не 3', async () => {
    const root = await createTempDir();
    await writeFileIn(root, 'angarika.config.mjs', 'export default 42;\n');

    const location = await discoverConfig({ cwd: root });
    await expect(loadConfig(location)).rejects.toBeInstanceOf(CliError);
    await expect(loadConfig(location)).rejects.toMatchObject({ code: 1 });
  });
});
