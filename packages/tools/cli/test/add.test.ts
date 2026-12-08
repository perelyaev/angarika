import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  createTempDir,
  pathExists,
  readFileIn,
  removeTempDirs,
  runIn,
  writeHealthyProject,
} from './helpers.js';

afterEach(removeTempDirs);

interface WebManifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
}

async function readJson<T>(directory: string, relativePath: string): Promise<T> {
  return JSON.parse(await readFileIn(directory, relativePath)) as T;
}

function npmCommand(): string | null {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  try {
    const probe = spawnSync(command, ['--version'], { encoding: 'utf8' });
    return probe.status === 0 ? command : null;
  } catch {
    return null;
  }
}

const NPM = npmCommand();

describe('add render', () => {
  it('react: web/ с @angarika/react, Vite и прокси; backend package.json не меняется', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const backendBefore = await readFileIn(directory, 'package.json');

    const result = await runIn(directory, ['add', 'render', 'react']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('added render react');
    expect(result.stdout).toContain('backend package.json не изменён');

    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.name).toBe('fixture-app-web');
    expect(manifest.dependencies?.['@angarika/react']).toBeDefined();
    expect(manifest.dependencies?.react).toBeDefined();
    expect(manifest.dependencies?.['@angarika/vue']).toBeUndefined();
    expect(manifest.devDependencies?.vite).toBeDefined();

    const viteConfig = await readFileIn(directory, join('web', 'vite.config.ts'));
    expect(viteConfig).toContain('http://127.0.0.1:3000');
    expect(viteConfig).toContain("path.replace(/^\\/api/u, '')");
    expect(viteConfig).toContain('@vitejs/plugin-react');

    expect(await pathExists(directory, join('web', 'src', 'App.tsx'))).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'main.tsx'))).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'api', 'client.ts'))).toBe(true);

    const main = await readFileIn(directory, join('web', 'src', 'main.tsx'));
    expect(main).toContain('AngarikaProvider');
    expect(main).toContain('@angarika/react');

    const client = await readFileIn(directory, join('web', 'src', 'api', 'client.ts'));
    expect(client).toContain('/api');
    expect(client).toContain('AbortSignal');

    // Контракт независимости: бэкенд не получает UI-рантайм.
    const backendAfter = await readFileIn(directory, 'package.json');
    expect(backendAfter).toBe(backendBefore);
    expect(JSON.stringify(JSON.parse(backendAfter))).not.toMatch(
      /"(react|vue|@angarika\/react|@angarika\/vue)"/u,
    );
  });

  it('vue: web/ с @angarika/vue, App.vue и плагином; без React-файлов', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'vue']);

    expect(result.code).toBe(0);

    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.dependencies?.['@angarika/vue']).toBeDefined();
    expect(manifest.dependencies?.vue).toBeDefined();
    expect(manifest.dependencies?.['@angarika/react']).toBeUndefined();
    expect(manifest.devDependencies?.['@vitejs/plugin-vue']).toBeDefined();

    expect(await pathExists(directory, join('web', 'src', 'App.vue'))).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'main.ts'))).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'App.tsx'))).toBe(false);

    const main = await readFileIn(directory, join('web', 'src', 'main.ts'));
    expect(main).toContain('createAngarikaPlugin');
    expect(main).toContain('@angarika/vue');

    const app = await readFileIn(directory, join('web', 'src', 'App.vue'));
    expect(app).toContain('useQuery');
    expect(app).toContain('initialData');
  });

  it('--dry-run: показывает план и ничего не пишет', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'react', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would create web/package.json');
    expect(result.stdout).toContain('would add render react → web/');
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(false);
  });

  it('--dry-run --json: framework и список файлов', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'vue', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      target: string;
      framework: string;
      dryRun: boolean;
      files: { path: string; action: string }[];
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('add');
    expect(payload.target).toBe('render');
    expect(payload.framework).toBe('vue');
    expect(payload.dryRun).toBe(true);
    expect(payload.files.length).toBeGreaterThan(5);
    expect(payload.files[0]?.path).toBe('web/package.json');
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(false);
  });

  it('неизвестный framework — exit 2', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'svelte']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неизвестный framework');
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(false);
  });

  it('без framework — exit 2', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('укажите framework');
  });

  it('неизвестная цель add — exit 2', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'deploy', 'react']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неизвестная цель');
  });

  it('вне проекта (нет package.json) — exit 1', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['add', 'render', 'react']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('package.json не найден');
  });

  it('существующий web/ без --force — exit 1, с --force перезаписывает и меняет framework', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    expect((await runIn(directory, ['add', 'render', 'react'])).code).toBe(0);

    const blocked = await runIn(directory, ['add', 'render', 'vue']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('уже существует');
    expect(await pathExists(directory, join('web', 'src', 'App.vue'))).toBe(false);

    const forced = await runIn(directory, ['add', 'render', 'vue', '--force']);
    expect(forced.code).toBe(0);
    expect(await pathExists(directory, join('web', 'src', 'App.vue'))).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'App.tsx'))).toBe(false);

    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.dependencies?.['@angarika/vue']).toBeDefined();
  });

  it('--no-input принимается (интерактивных вопросов нет)', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'react', '--no-input']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(true);
  });

  it('backend остаётся независимым: в его package.json и node_modules нет react/vue', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    expect((await runIn(directory, ['add', 'render', 'react'])).code).toBe(0);

    const backend = await readJson<{
      dependencies?: Readonly<Record<string, string>>;
      devDependencies?: Readonly<Record<string, string>>;
    }>(directory, 'package.json');
    const declared = { ...backend.dependencies, ...backend.devDependencies };

    for (const name of ['react', 'react-dom', 'vue', '@angarika/react', '@angarika/vue']) {
      expect(declared[name]).toBeUndefined();
    }

    // web/ — отдельный npm-пакет: его зависимости не попадают в node_modules
    // бэкенда и не резолвятся из него (npm ls-проверка ниже).
    for (const name of ['react', 'vue']) {
      expect(await pathExists(directory, join('node_modules', name))).toBe(false);
    }
  });

  it.skipIf(NPM === null)('npm ls react vue в backend-проекте пустой', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    expect((await runIn(directory, ['add', 'render', 'react'])).code).toBe(0);

    const npm = NPM ?? 'npm';
    const listed = spawnSync(npm, ['ls', 'react', 'vue', '--json', '--depth=0'], {
      cwd: directory,
      encoding: 'utf8',
    });

    let payload: unknown;
    try {
      payload = JSON.parse(listed.stdout) as unknown;
    } catch {
      payload = null;
    }

    if (payload !== null) {
      expect(JSON.stringify(payload)).not.toMatch(/"(react|vue)@?[^"]*"/u);
    } else {
      expect(`${listed.stdout}${listed.stderr}`).not.toContain('react@');
      expect(`${listed.stdout}${listed.stderr}`).not.toContain('vue@');
    }
  });
});
