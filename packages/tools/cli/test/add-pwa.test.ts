import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PWA_APP_REGISTRATION, PWA_DEPENDENCY_RANGE } from '@angarika/pwa/cli';
import { findRegisteredRoutes, patchAppRegistration } from '../src/app-patch.js';
import {
  CLI_PACKAGE_DIR,
  createTempDir,
  pathExists,
  readFileIn,
  removeTempDirs,
  runIn,
  writeFileIn,
} from './helpers.js';

afterEach(removeTempDirs);

/**
 * Пакеты версионируются независимо (changesets): `@angarika/pwa` может быть
 * на 3.34.0, когда CLI уже 3.35.0. Рецепт ссылается на диапазон pwa, поэтому
 * проверяем именно его, а не версию самого CLI.
 */
const pwaRange = PWA_DEPENDENCY_RANGE;

async function patchPwaApp(
  source: string,
): Promise<Awaited<ReturnType<typeof patchAppRegistration>>> {
  return await patchAppRegistration(source, PWA_APP_REGISTRATION);
}

async function writePwaProject(directory: string): Promise<void> {
  await writeFileIn(
    directory,
    'package.json',
    JSON.stringify(
      {
        name: 'fixture-pwa',
        private: true,
        version: '0.1.0',
        type: 'module',
        scripts: { dev: 'tsx src/app.ts', start: 'tsx src/app.ts', typecheck: 'tsc --noEmit' },
        dependencies: { '@angarika/core': '^1.0.1', '@angarika/node': '^1.0.1' },
        devDependencies: { tsx: '^4.23.15', typescript: '5.9.3' },
      },
      null,
      2,
    ) + '\n',
  );
  await writeFileIn(
    directory,
    'src/app.ts',
    [
      "import { createApp } from '@angarika/core';",
      "import { serve } from '@angarika/node';",
      '',
      'const app = createApp()',
      "  .get('/', () => ({ ok: true, service: 'fixture-pwa' }));",
      '',
      "const handle = serve(app, { port: 3000, host: '127.0.0.1' });",
      'await handle.ready();',
      '',
    ].join('\n'),
  );
}

async function linkWorkspacePackages(directory: string): Promise<void> {
  const scope = join(directory, 'node_modules', '@angarika');
  await mkdir(scope, { recursive: true });
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  const packages = join(CLI_PACKAGE_DIR, '..', '..');
  await symlink(join(packages, 'backend', 'core'), join(scope, 'core'), type);
  await symlink(join(packages, 'frontend', 'pwa'), join(scope, 'pwa'), type);

  // pwa:check разбирает app.ts статически через typescript; в фикстуре
  // node_modules нет, поэтому линкуем пакет из CLI-окружения.
  const typescript = join(CLI_PACKAGE_DIR, 'node_modules', 'typescript');
  if (existsSync(typescript)) {
    await symlink(typescript, join(directory, 'node_modules', 'typescript'), type);
  }
}

function runPwaCheck(directory: string): ReturnType<typeof spawnSync> {
  // Через node + tsx/cli.mjs, а не .bin/tsx.CMD: путь репозитория может
  // содержать пробелы ("DeepSeek Harnes"), и shell-запуск разваливается.
  const tsx = join(CLI_PACKAGE_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  return spawnSync(process.execPath, [tsx, 'scripts/pwa-check.ts'], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, NO_COLOR: '1' },
  });
}

interface PwaPayload {
  readonly command: string;
  readonly target: string;
  readonly dryRun: boolean;
  readonly files: readonly { readonly path: string; readonly action: string }[];
  readonly package: { readonly changed: boolean; readonly actions: readonly string[] };
  readonly app: { readonly path: string; readonly action: string; readonly reason: string };
  readonly next: readonly string[];
}

describe('add pwa', () => {
  it('создаёт маршруты/иконки/offline, добавляет зависимость и подключает registerPwa', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const appBefore = await readFileIn(directory, 'src/app.ts');

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('added pwa');
    expect(result.stdout).toContain('modified src/app.ts');
    expect(result.stdout).toContain('next: установите зависимости и выполните скрипт pwa:check');

    for (const relative of [
      'src/pwa.ts',
      'scripts/pwa-check.ts',
      'pwa/offline.html',
      'pwa/icons/icon-192.png',
      'pwa/icons/icon-512.png',
    ]) {
      expect(await pathExists(directory, relative), relative).toBe(true);
    }

    const manifest = JSON.parse(await readFileIn(directory, 'package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    expect(manifest.dependencies?.['@angarika/pwa']).toBe(pwaRange);
    expect(manifest.scripts?.['pwa:check']).toBe('tsx scripts/pwa-check.ts');
    expect(manifest.scripts?.['deploy-check']).toBe('npm run doctor && npm run pwa:check');
    expect(manifest.devDependencies?.tsx).toBe('^4.23.15');

    const appAfter = await readFileIn(directory, 'src/app.ts');
    expect(appAfter).toContain("import { registerPwa } from './pwa.js';");
    expect(appAfter).toContain('registerPwa(app);');
    expect(appAfter.indexOf('registerPwa(app);')).toBeLessThan(appAfter.indexOf('serve(app'));
    expect(appAfter).not.toBe(appBefore);

    const pwa = await readFileIn(directory, 'src/pwa.ts');
    expect(pwa).toContain("app.get('/manifest.webmanifest'");
    expect(pwa).toContain("app.get('/sw.js'");
    expect(pwa).toContain("app.get('/pwa-register.js'");
    expect(pwa).toContain('export default registerPwa;');
    expect(pwa).toContain("app.get('/offline'");
    expect(pwa).toContain('app.get(src');
    expect(pwa).toContain('buildServiceWorker');
    expect(pwa).toContain("projectFile('pwa/icons/'");

    const offline = await readFileIn(directory, 'pwa/offline.html');
    expect(offline).toContain('Нет сети');
    expect(await pathExists(directory, 'pwa/icons/icon-192.png')).toBe(true);
  });

  it('сгенерированный pwa:check проходит контракт manifest/sw/icons/offline', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await linkWorkspacePackages(directory);

    const checked = runPwaCheck(directory);

    expect(checked.status, `${String(checked.stdout)}${String(checked.stderr)}`).toBe(0);
    expect(checked.stdout).toContain('PASS manifest: 200, application/manifest+json');
    expect(checked.stdout).toContain('PASS /icons/icon-192.png: PNG 192x192, image/png');
    expect(checked.stdout).toContain('PASS /icons/icon-512.png: PNG 512x512, image/png');
    expect(checked.stdout).toContain('PASS pwa-register.js: JS-клиент регистрирует /sw.js');
    expect(checked.stdout).toContain(
      'PASS app wiring: src/app.ts импортирует и вызывает registerPwa',
    );
    expect(checked.stdout).toContain('PASS registerPwa идемпотентен на том же app');
    expect(checked.stdout).toContain(
      'PASS sw.js: безопасный дефолт — HTML не кэшируется как force-cache',
    );
    expect(checked.stdout).toContain('PASS offline: 200, HTML, public max-age=0');
    expect(checked.stdout).toContain('pwa-check: OK');
  });

  it('pwa:check разбирает опции app.ts статически, без исполнения приложения', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "import { createApp } from '@angarika/core';",
        'export const app = createApp().get("/", () => ({ ok: true }));',
        'export default app;',
        '',
      ].join('\n'),
    );

    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await linkWorkspacePackages(directory);

    const checked = runPwaCheck(directory);

    expect(checked.status, `${String(checked.stdout)}${String(checked.stderr)}`).toBe(0);
    expect(checked.stdout).toContain('кастомные опции registerPwa не найдены');
    expect(checked.stdout).toContain('pwa-check: OK');
  });

  it('pwa:check статически ловит force-cache на нестандартном HTML-префиксе', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await linkWorkspacePackages(directory);
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "import { createApp } from '@angarika/core';",
        "import { registerPwa } from './pwa.js';",
        'export const app = createApp().get("/", () => ({ ok: true }));',
        "registerPwa(app, { routes: { '/docs': { cache: 'force-cache' } } });",
        'export default app;',
        '',
      ].join('\n'),
    );

    const checked = runPwaCheck(directory);
    const output = `${String(checked.stdout)}${String(checked.stderr)}`;

    expect(checked.status, output).not.toBe(0);
    expect(output).toContain('FAIL custom options: force-cache только на безопасных префиксах');
    expect(output).toContain('/docs');
    expect(output).toContain('опции src/app.ts проверены статически');
  });

  it('add pwa видит PWA-маршрут, объявленный в локальном импорте app.ts', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    await writeFileIn(
      directory,
      'src/routes/extra.ts',
      [
        "import { createApp } from '@angarika/core';",
        "export const extra = createApp().get('/offline', () => ({ ok: true }));",
        '',
      ].join('\n'),
    );
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "import './routes/extra.js';",
        "import { createApp } from '@angarika/core';",
        'export const app = createApp().get("/", () => ({ ok: true }));',
        'export default app;',
        '',
      ].join('\n'),
    );

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('подключённых модулях');
    expect(result.stderr).toContain('/offline');
  });

  it('add pwa предупреждает о нерезолвленном локальном импорте', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "import './routes/missing.js';",
        "import { createApp } from '@angarika/core';",
        'export const app = createApp().get("/", () => ({ ok: true }));',
        'export default app;',
        '',
      ].join('\n'),
    );

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      'note: не удалось проверить локальные модули: ./routes/missing.js',
    );
  });

  it('pwa:check не считает закомментированные import/вызов подключением', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await linkWorkspacePackages(directory);
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "// import { registerPwa } from './pwa.js';",
        '// registerPwa(app);',
        'export const value = 1;',
        '',
      ].join('\n'),
    );

    const checked = runPwaCheck(directory);

    expect(checked.status).not.toBe(0);
    expect(checked.stdout).toContain(
      'FAIL app wiring: src/app.ts импортирует и вызывает registerPwa',
    );
    expect(`${String(checked.stdout)}${String(checked.stderr)}`).toContain('pwa-check:');
  });

  it('pwa:check не путает type-only import и чужой registerPwa с подключением', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await linkWorkspacePackages(directory);
    await writeFileIn(
      directory,
      'src/app.ts',
      [
        "import type { PwaOptions } from './pwa.js';",
        "import { registerPwa } from './other.js';",
        'const app = { opts: {} as PwaOptions };',
        'registerPwa(app);',
        'export const value = 1;',
        '',
      ].join('\n'),
    );

    const checked = runPwaCheck(directory);

    expect(checked.status).not.toBe(0);
    expect(checked.stdout).toContain(
      'FAIL app wiring: src/app.ts импортирует и вызывает registerPwa',
    );
  });

  it('повторный запуск идемпотентен: файлы, package.json и app.ts не меняются', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    const snapshot = async (): Promise<string[]> => {
      const paths = [
        'package.json',
        'src/app.ts',
        'src/pwa.ts',
        'scripts/pwa-check.ts',
        'pwa/offline.html',
      ];
      return Promise.all(paths.map((path) => readFileIn(directory, path)));
    };
    const before = await snapshot();

    const second = await runIn(directory, ['add', 'pwa']);
    const after = await snapshot();

    expect(second.code).toBe(0);
    expect(second.stderr).toBe('');
    expect(second.stdout).toContain('pwa already configured');
    expect(second.stdout).toContain('src/app.ts — registerPwa уже подключён');
    expect(after).toEqual(before);
    expect(after[1]?.match(/registerPwa\(app\)/gu)).toHaveLength(1);
  });

  it('--dry-run показывает план и ничего не пишет; --json отдаёт структуру', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const packageBefore = await readFileIn(directory, 'package.json');
    const appBefore = await readFileIn(directory, 'src/app.ts');

    const dry = await runIn(directory, ['add', 'pwa', '--dry-run', '--json']);
    const payload = JSON.parse(dry.stdout) as PwaPayload;

    expect(dry.code).toBe(0);
    expect(payload.command).toBe('add');
    expect(payload.target).toBe('pwa');
    expect(payload.dryRun).toBe(true);
    expect(payload.files).toContainEqual({ path: 'src/pwa.ts', action: 'create' });
    expect(payload.files).toContainEqual({ path: 'pwa/icons/icon-512.png', action: 'create' });
    expect(payload.package.changed).toBe(true);
    expect(payload.package.actions).toContain(`add dependency @angarika/pwa@${pwaRange}`);
    expect(payload.app.action).toBe('modify');
    expect(payload.next).toEqual(['npm install', 'npm run pwa:check']);
    expect(await readFileIn(directory, 'package.json')).toBe(packageBefore);
    expect(await readFileIn(directory, 'src/app.ts')).toBe(appBefore);
    expect(await pathExists(directory, 'src/pwa.ts')).toBe(false);
    expect(await pathExists(directory, 'pwa/icons/icon-192.png')).toBe(false);
  });

  it('--dry-run при конфликте показывает conflict и не падает, не меняя файлы', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    await writeFileIn(directory, 'pwa/offline.html', '<h1>мой офлайн</h1>\n');

    const dry = await runIn(directory, ['add', 'pwa', '--dry-run', '--json']);
    const payload = JSON.parse(dry.stdout) as PwaPayload;

    expect(dry.code).toBe(0);
    expect(payload.files).toContainEqual({ path: 'pwa/offline.html', action: 'conflict' });
    expect(await readFileIn(directory, 'pwa/offline.html')).toBe('<h1>мой офлайн</h1>\n');

    const blocked = await runIn(directory, ['add', 'pwa']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(blocked.stderr).not.toContain('--dry-run, чтобы увидеть план');

    const forcedDry = await runIn(directory, ['add', 'pwa', '--dry-run', '--force', '--json']);
    const forcedPayload = JSON.parse(forcedDry.stdout) as PwaPayload;
    expect(forcedDry.code).toBe(0);
    expect(forcedPayload.files).toContainEqual({
      path: 'pwa/offline.html',
      action: 'overwrite',
    });
    expect(await readFileIn(directory, 'pwa/offline.html')).toBe('<h1>мой офлайн</h1>\n');
  });

  it('конфликт файла без --force — exit 1 и ничего не меняет; --force перезаписывает', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    await writeFileIn(directory, 'src/pwa.ts', '// мой файл\n');
    const packageBefore = await readFileIn(directory, 'package.json');
    const appBefore = await readFileIn(directory, 'src/app.ts');

    const blocked = await runIn(directory, ['add', 'pwa']);

    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('уже существует и отличается');
    expect(await readFileIn(directory, 'src/pwa.ts')).toBe('// мой файл\n');
    expect(await readFileIn(directory, 'package.json')).toBe(packageBefore);
    expect(await readFileIn(directory, 'src/app.ts')).toBe(appBefore);
    expect(await pathExists(directory, 'scripts/pwa-check.ts')).toBe(false);

    const forced = await runIn(directory, ['add', 'pwa', '--force']);
    expect(forced.code).toBe(0);
    expect(await readFileIn(directory, 'src/pwa.ts')).toContain('registerPwa');
    expect(await pathExists(directory, 'scripts/pwa-check.ts')).toBe(true);
  });

  it('чужой скрипт pwa:check без --force — конфликт; --force заменяет', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const parsed = JSON.parse(await readFileIn(directory, 'package.json')) as {
      scripts: Record<string, string>;
    };
    parsed.scripts['pwa:check'] = 'node my-check.js';
    await writeFileIn(directory, 'package.json', `${JSON.stringify(parsed, null, 2)}\n`);

    const blocked = await runIn(directory, ['add', 'pwa']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('pwa:check');
    expect(await pathExists(directory, 'src/pwa.ts')).toBe(false);

    expect((await runIn(directory, ['add', 'pwa', '--force'])).code).toBe(0);
    const after = JSON.parse(await readFileIn(directory, 'package.json')) as {
      scripts: Record<string, string>;
    };
    expect(after.scripts['pwa:check']).toBe('tsx scripts/pwa-check.ts');
  });

  it('чужой deploy-check без --force — конфликт; --force заменяет', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const parsed = JSON.parse(await readFileIn(directory, 'package.json')) as {
      scripts: Record<string, string>;
    };
    parsed.scripts['deploy-check'] = 'node deploy.js';
    await writeFileIn(directory, 'package.json', `${JSON.stringify(parsed, null, 2)}\n`);

    const blocked = await runIn(directory, ['add', 'pwa']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('deploy-check');
    expect(await pathExists(directory, 'src/pwa.ts')).toBe(false);

    expect((await runIn(directory, ['add', 'pwa', '--force'])).code).toBe(0);
    const after = JSON.parse(await readFileIn(directory, 'package.json')) as {
      scripts: Record<string, string>;
    };
    expect(after.scripts['deploy-check']).toBe('npm run doctor && npm run pwa:check');
  });

  it('@angarika/pwa из devDependencies переносится в dependencies без дубля', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const parsed = JSON.parse(await readFileIn(directory, 'package.json')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    parsed.devDependencies['@angarika/pwa'] = '^1.18.0';
    await writeFileIn(directory, 'package.json', `${JSON.stringify(parsed, null, 2)}\n`);

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(0);
    const after = JSON.parse(await readFileIn(directory, 'package.json')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(after.dependencies['@angarika/pwa']).toBe('^1.18.0');
    expect(after.devDependencies['@angarika/pwa']).toBeUndefined();
    expect(result.stdout).toContain('added pwa');
  });

  it('нестандартный app.ts: файлы созданы, но подключение остаётся ручным', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    await writeFileIn(directory, 'src/app.ts', 'export const value = 1;\n');

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('manual: src/app.ts');
    expect(await readFileIn(directory, 'src/app.ts')).toBe('export const value = 1;\n');
    expect(await pathExists(directory, 'src/pwa.ts')).toBe(true);
  });

  it('существующий маршрут /offline — ошибка до записи файлов, а не ложный успех', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const appBefore = [
      "import { createApp } from '@angarika/core';",
      "import { serve } from '@angarika/node';",
      '',
      'const app = createApp()',
      "  .get('/', () => ({ ok: true }))",
      "  .get('/offline', () => ({ fallback: true }));",
      '',
      'const handle = serve(app);',
      'await handle.ready();',
      '',
    ].join('\n');
    await writeFileIn(directory, 'src/app.ts', appBefore);
    const packageBefore = await readFileIn(directory, 'package.json');

    const result = await runIn(directory, ['add', 'pwa']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('/offline');
    expect(await readFileIn(directory, 'src/app.ts')).toBe(appBefore);
    expect(await readFileIn(directory, 'package.json')).toBe(packageBefore);
    expect(await pathExists(directory, 'src/pwa.ts')).toBe(false);
  });

  it('без tsx в проекте добавляет devDependency; без package.json — exit 1', async () => {
    const directory = await createTempDir();
    await writePwaProject(directory);
    const parsed = JSON.parse(await readFileIn(directory, 'package.json')) as {
      devDependencies: Record<string, string>;
    };
    delete parsed.devDependencies.tsx;
    await writeFileIn(directory, 'package.json', `${JSON.stringify(parsed, null, 2)}\n`);

    expect((await runIn(directory, ['add', 'pwa'])).code).toBe(0);
    const after = JSON.parse(await readFileIn(directory, 'package.json')) as {
      devDependencies: Record<string, string>;
    };
    expect(after.devDependencies.tsx).toBe('^4.23.15');

    const empty = await createTempDir();
    const missing = await runIn(empty, ['add', 'pwa']);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('package.json не найден');
  });
});

describe('patchPwaApp', () => {
  it('игнорирует serve(app) и registerPwa(app) в комментариях и строках', async () => {
    const comments = [
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      '/** TODO: registerPwa(app) before serve(app) */',
      'const note = "serve(app) and registerPwa(app)";',
      'export default app;',
      '',
    ].join('\n');
    const patched = await patchPwaApp(comments);
    expect(patched.changed).toBe(true);
    expect(patched.mounted).toBe(true);
    expect(patched.content).toContain("import { registerPwa } from './pwa.js';");
    expect(patched.content).toContain(
      'const app = createApp();\nregisterPwa(app);\n/** TODO: registerPwa(app) before serve(app) */',
    );
    expect(patched.content.indexOf('registerPwa(app);')).toBeGreaterThan(
      patched.content.indexOf('const app = createApp();'),
    );
  });

  it('игнорирует template literal с serve(app)', async () => {
    const source = [
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'const text = `use serve(app) here`;',
      'const handle = serve(app);',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    const callIndex = patched.content.lastIndexOf('registerPwa(app);');
    expect(callIndex).toBeGreaterThan(patched.content.indexOf('const app = createApp();'));
    expect(patched.content).toContain('const app = createApp();\nregisterPwa(app);\nconst text =');
  });

  it('существующий import type из ./pwa.js не подавляет value-import registerPwa', async () => {
    const source = [
      "import type { PwaOptions } from './pwa.js';",
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'const handle = serve(app);',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content).toContain(
      "import { registerPwa } from './pwa.js';\nimport type { PwaOptions } from './pwa.js';",
    );
    expect(patched.content).toContain('registerPwa(app);');
  });

  it('не дублирует value-import, если registerPwa уже импортирован', async () => {
    const source = [
      "import { registerPwa } from './pwa.js';",
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'const handle = serve(app);',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content.match(/from '\.\/pwa\.js'/gu)).toHaveLength(1);
  });

  it('реальный комментарий с registerPwa не считается вызовом', async () => {
    const source = [
      '// TODO: registerPwa(app) before serve',
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'const handle = serve(app);',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content).toContain('registerPwa(app);');
  });

  it('registerPwa из другого модуля не считается нашим: берётся alias из ./pwa.js', async () => {
    const source = [
      "import { registerPwa } from './other.js';",
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'export default app;',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.mounted).toBe(true);
    expect(patched.content).toContain(
      "import { registerPwa as registerAngarikaPwa } from './pwa.js';",
    );
    expect(patched.content).toContain('registerAngarikaPwa(app);');
    expect(patched.content).toContain("import { registerPwa } from './other.js';");
  });

  it('регистрирует после объявления app, даже если serve(app) в условии, функции или объекте', async () => {
    const base = ["import { createApp } from '@angarika/core';", 'const app = createApp();'];
    const cases = [
      [...base, 'if (process.env.PORT)', '  serve(app);', ''].join('\n'),
      [...base, 'const start = () =>', '  serve(app);', ''].join('\n'),
      [...base, 'const server = {', '  start: () => serve(app),', '};', ''].join('\n'),
      [...base, 'if (process.env.PORT)', '  var handle = serve(app);', ''].join('\n'),
    ];
    for (const source of cases) {
      const patched = await patchPwaApp(source);
      expect(patched.changed).toBe(true);
      expect(patched.mounted).toBe(true);
      expect(patched.content).toContain('const app = createApp();\nregisterPwa(app);\n');
      expect(patched.content.indexOf('registerPwa(app);')).toBeLessThan(
        patched.content.indexOf('serve(app)'),
      );
    }
  });

  it('два createApp: выбирает тот app, который передан в serve', async () => {
    const source = [
      "import { createApp } from '@angarika/core';",
      "import { serve } from '@angarika/node';",
      'const admin = createApp();',
      'const app = createApp();',
      'if (import.meta.main) {',
      '  await serve(app);',
      '}',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content).toContain(
      'const app = createApp();\nregisterPwa(app);\nif (import.meta.main) {',
    );
    expect(patched.content).not.toContain('registerPwa(admin)');
    expect(patched.content).toContain('const admin = createApp();\nconst app = createApp();');
    expect(patched.content).not.toContain('{\n  registerPwa(app);');
  });

  it('вставляет import после shebang, ts-nocheck, triple-slash и лицензии', async () => {
    const source = [
      '#!/usr/bin/env node',
      '// @ts-nocheck',
      '/// <reference types="node" />',
      '/* license header */',
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'export default app;',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(
      patched.content.startsWith(
        '#!/usr/bin/env node\n// @ts-nocheck\n/// <reference types="node" />\n/* license header */\n',
      ),
    ).toBe(true);
    expect(patched.content.indexOf('import { registerPwa }')).toBeGreaterThan(
      patched.content.indexOf('/* license header */'),
    );
    expect(patched.content).toContain('registerPwa(app);');
  });

  it('CRLF-файл остаётся CRLF, отступ блока сохраняется', async () => {
    const source = [
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'if (import.meta.main) {',
      '  await serve(app);',
      '}',
      '',
    ].join('\r\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content).toContain(
      'const app = createApp();\r\nregisterPwa(app);\r\nif (import.meta.main) {\r\n  await serve(app);',
    );
    expect(patched.content.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('несколько createApp без serve/export/default остаются manual', async () => {
    const source = [
      "import { createApp } from '@angarika/core';",
      'const admin = createApp();',
      'const other = createApp();',
      'void admin;',
      'void other;',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(false);
    expect(patched.mounted).toBe(false);
    expect(patched.content).toBe(source);
    expect(patched.reason).toContain('однозначно выбрать');
  });

  it('комментарий внутри import specifiers не ломает распознавание value-import', async () => {
    const source = [
      'import {',
      '  // pwa helper',
      '  registerPwa',
      "} from './pwa.js';",
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'const handle = serve(app);',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.content.match(/from '\.\/pwa\.js'/gu)).toHaveLength(1);
    expect(patched.content).toContain('registerPwa(app);');
  });

  it('default-импорт registerPwa из ./pwa.js не считается named-binding: добавляется alias', async () => {
    const source = [
      "import registerPwa from './pwa.js';",
      "import { createApp } from '@angarika/core';",
      'const app = createApp();',
      'export default app;',
      '',
    ].join('\n');
    const patched = await patchPwaApp(source);
    expect(patched.changed).toBe(true);
    expect(patched.mounted).toBe(true);
    expect(patched.content).toContain(
      "import { registerPwa as registerAngarikaPwa } from './pwa.js';",
    );
    expect(patched.content).toContain('registerAngarikaPwa(app);');
    expect(patched.content).toContain("import registerPwa from './pwa.js';");
  });
});

describe('AST-патчер: маршруты и кандидаты', () => {
  it('findRegisteredRoutes видит get/on/ws, локальные константы и шаблоны', async () => {
    const source = [
      "const OFFLINE = '/offline';",
      "const WS = '/ws';",
      'const app = createApp();',
      'app.get(OFFLINE);',
      "app.on('GET', '/done');",
      'app.ws(`/ws`);',
      "app.get('/missing');",
    ].join('\n');

    const found = await findRegisteredRoutes(source, ['/offline', '/done', '/ws', '/missing']);
    expect(found).toEqual(['/offline', '/done', '/ws', '/missing']);

    const partial = await findRegisteredRoutes(source, ['/offline', '/absent']);
    expect(partial).toEqual(['/offline']);
  });

  it('on с путём вторым аргументом не путает метод с путём', async () => {
    const found = await findRegisteredRoutes("app.on('GET', '/healthz');", ['/healthz', '/GET']);
    expect(found).toEqual(['/healthz']);
  });

  it('createApp().routes() не считается приложением для registerPwa', async () => {
    const patched = await patchPwaApp('const routes = createApp().routes();\n');

    expect(patched.mounted).toBe(false);
    expect(patched.reason).toContain('не найден const app = createApp');
    expect(patched.content).not.toContain('registerPwa(routes)');
  });
});
