import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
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
  it('создаёт web/ с @angarika/react, Vite и прокси; backend package.json не меняется', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const backendBefore = await readFileIn(directory, 'package.json');

    const result = await runIn(directory, ['add', 'render']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('added render →');
    expect(result.stdout).toContain('backend package.json не изменён');

    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.name).toBe('fixture-app-web');
    expect(manifest.dependencies?.['@angarika/react']).toBeDefined();
    expect(manifest.dependencies?.react).toBeDefined();
    expect(manifest.devDependencies?.vite).toBeDefined();
    expect(manifest.scripts?.dev).toBe('vite');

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
    expect(JSON.stringify(JSON.parse(backendAfter))).not.toMatch(/"(react|@angarika\/react)"/u);
  });

  it('форма 2.0–2.1 `add render react` принимается как React', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'react']);

    expect(result.code).toBe(0);
    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.dependencies?.['@angarika/react']).toBeDefined();
  });

  it('`add render vue` — exit 2 с объяснением, что Vue удалён', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', 'vue']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Vue-адаптер удалён');
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(false);
  });

  it('--dry-run: показывает план и ничего не пишет', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', '--dry-run']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('would create web/package.json');
    expect(result.stdout).toContain('would add render → web/');
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(false);
  });

  it('--dry-run --json: список файлов без framework', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', '--dry-run', '--json']);
    const payload = JSON.parse(result.stdout) as {
      command: string;
      target: string;
      dryRun: boolean;
      files: { path: string; action: string }[];
    };

    expect(result.code).toBe(0);
    expect(payload.command).toBe('add');
    expect(payload.target).toBe('render');
    expect(payload.dryRun).toBe(true);
    expect(payload).not.toHaveProperty('framework');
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

  it('неизвестная цель add — exit 2', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'deploy', 'react']);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('неизвестная цель');
  });

  it('вне проекта (нет package.json) — exit 1', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['add', 'render']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('package.json не найден');
  });

  it('существующий web/ без --force — exit 1; с --force удаляет legacy Vue-entry', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    expect((await runIn(directory, ['add', 'render'])).code).toBe(0);

    const blocked = await runIn(directory, ['add', 'render']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('уже существует');

    // Проект, обновлённый с 2.0–2.1, мог сохранить Vue-entry.
    await writeHealthyProject(directory);
    await runIn(directory, ['add', 'render']);
    const legacy = await import('node:fs/promises');
    await legacy.writeFile(join(directory, 'web', 'src', 'App.vue'), '<template></template>\n');
    await legacy.writeFile(join(directory, 'web', 'src', 'main.ts'), '// legacy vue\n');
    await legacy.writeFile(join(directory, 'web', 'src', 'env.d.ts'), '// legacy vue\n');

    const forced = await runIn(directory, ['add', 'render', '--force']);
    expect(forced.code).toBe(0);
    expect(await pathExists(directory, join('web', 'src', 'App.vue'))).toBe(false);
    expect(await pathExists(directory, join('web', 'src', 'main.ts'))).toBe(false);
    expect(await pathExists(directory, join('web', 'src', 'env.d.ts'))).toBe(false);
    expect(await pathExists(directory, join('web', 'src', 'App.tsx'))).toBe(true);

    const manifest = await readJson<WebManifest>(directory, join('web', 'package.json'));
    expect(manifest.dependencies?.['@angarika/react']).toBeDefined();
  });

  it('--no-input принимается (интерактивных вопросов нет)', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'render', '--no-input']);

    expect(result.code).toBe(0);
    expect(await pathExists(directory, join('web', 'package.json'))).toBe(true);
  });

  it('backend остаётся независимым: в его package.json и node_modules нет React', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    expect((await runIn(directory, ['add', 'render'])).code).toBe(0);

    const backend = await readJson<{
      dependencies?: Readonly<Record<string, string>>;
      devDependencies?: Readonly<Record<string, string>>;
    }>(directory, 'package.json');
    const declared = { ...backend.dependencies, ...backend.devDependencies };

    for (const name of ['react', 'react-dom', '@angarika/react']) {
      expect(declared[name]).toBeUndefined();
    }

    // web/ — отдельный npm-пакет: его зависимости не попадают в node_modules
    // бэкенда и не резолвятся из него (npm ls-проверка ниже).
    expect(await pathExists(directory, join('node_modules', 'react'))).toBe(false);
  });

  it.skipIf(NPM === null)('npm ls react в backend-проекте пустой', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    expect((await runIn(directory, ['add', 'render'])).code).toBe(0);

    const npm = NPM ?? 'npm';
    const listed = spawnSync(npm, ['ls', 'react', '--json', '--depth=0'], {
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
      expect(JSON.stringify(payload)).not.toMatch(/"react@?[^"]*"/u);
    } else {
      expect(`${listed.stdout}${listed.stderr}`).not.toContain('react@');
    }
  });
});

describe('add ui', () => {
  async function projectWithWeb(): Promise<string> {
    const directory = await createTempDir();
    await writeHealthyProject(directory);
    const render = await runIn(directory, ['add', 'render']);
    expect(render.code).toBe(0);
    return directory;
  }

  it('без web/ — exit 3 с подсказкой add render', async () => {
    const directory = await createTempDir();
    await writeHealthyProject(directory);

    const result = await runIn(directory, ['add', 'ui']);

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('angarika add render');
    expect(await pathExists(directory, join('web', 'src', 'components', 'ui'))).toBe(false);
  });

  it('копирует компоненты и токены; web/package.json не меняется', async () => {
    const directory = await projectWithWeb();
    const webBefore = await readFileIn(directory, join('web', 'package.json'));

    const result = await runIn(directory, ['add', 'ui']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('added ui →');
    expect(result.stdout).toContain('28 файлов');

    const files = await readdir(join(directory, 'web', 'src', 'components', 'ui'));
    expect(files.sort()).toEqual(
      [
        'README.md',
        'alert-dialog.tsx',
        'alert.tsx',
        'avatar.tsx',
        'badge.tsx',
        'button.tsx',
        'card.tsx',
        'checkbox.tsx',
        'cn.ts',
        'dialog.tsx',
        'dropdown.tsx',
        'form.tsx',
        'index.ts',
        'input.tsx',
        'label.tsx',
        'progress.tsx',
        'separator.tsx',
        'sheet.tsx',
        'sidebar-nav.tsx',
        'skeleton.tsx',
        'spinner.tsx',
        'switch.tsx',
        'table.tsx',
        'tabs.tsx',
        'textarea.tsx',
        'toast.tsx',
        'tooltip.tsx',
        'ui.css',
      ].sort(),
    );

    const css = await readFileIn(directory, join('web', 'src', 'components', 'ui', 'ui.css'));
    expect(css).toContain('--ui-primary');
    expect(css).toContain(":root[data-theme='dark']");
    expect(css).toContain('.ui-button--outline');

    const button = await readFileIn(
      directory,
      join('web', 'src', 'components', 'ui', 'button.tsx'),
    );
    expect(button).toContain("import * as React from 'react'");
    expect(button).toContain('React.forwardRef');
    expect(button).not.toContain('@radix-ui');
    expect(button).not.toContain('class-variance-authority');

    const webAfter = await readFileIn(directory, join('web', 'package.json'));
    expect(webAfter).toBe(webBefore);
  });

  it('повторный запуск — идемпотентный: already up to date', async () => {
    const directory = await projectWithWeb();
    expect((await runIn(directory, ['add', 'ui'])).code).toBe(0);

    const again = await runIn(directory, ['add', 'ui']);

    expect(again.code).toBe(0);
    expect(again.stdout).toContain('ui already up to date');
  });

  it('ручная правка без --force — exit 1, с --force перезаписывает', async () => {
    const directory = await projectWithWeb();
    expect((await runIn(directory, ['add', 'ui'])).code).toBe(0);

    const buttonPath = join(directory, 'web', 'src', 'components', 'ui', 'button.tsx');
    await writeFile(buttonPath, '// custom\n', 'utf8');

    const blocked = await runIn(directory, ['add', 'ui']);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('изменены вручную');

    const forced = await runIn(directory, ['add', 'ui', '--force']);
    expect(forced.code).toBe(0);
    const button = await readFileIn(
      directory,
      join('web', 'src', 'components', 'ui', 'button.tsx'),
    );
    expect(button).toContain('React.forwardRef');
  });

  it('--dry-run и --json: план без записи', async () => {
    const directory = await projectWithWeb();

    const dry = await runIn(directory, ['add', 'ui', '--dry-run', '--json']);
    const payload = JSON.parse(dry.stdout) as {
      command: string;
      target: string;
      dryRun: boolean;
      files: { path: string; action: string }[];
    };

    expect(dry.code).toBe(0);
    expect(payload.command).toBe('add');
    expect(payload.target).toBe('ui');
    expect(payload.dryRun).toBe(true);
    expect(payload.files).toHaveLength(28);
    expect(payload.files.every((file) => file.action === 'create')).toBe(true);
    expect(await pathExists(directory, join('web', 'src', 'components', 'ui', 'button.tsx'))).toBe(
      false,
    );
  });

  it('вне проекта (нет package.json) — exit 1', async () => {
    const directory = await createTempDir();

    const result = await runIn(directory, ['add', 'ui']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('package.json не найден');
  });
});
