import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CliError, UsageError, errorMessage } from '../errors.js';
import { fileExists, readJsonFile } from '../project.js';
import { sanitizeName } from '../templates.js';
import { defineCommand, type Command } from '../types.js';
import { displayPath, isRecord } from '../util.js';

type CreateProjectFn = (name: string, targetDirectory?: string) => Promise<unknown>;

const CREATE_ANGARIKA = 'create-angarika';

/** Путь к package.json create-angarika из cwd или из самого CLI-пакета. */
function resolveCreateAngarikaManifest(root: string): string | null {
  try {
    const requireFrom = createRequire(join(root, '__angarika_cli__.cjs'));
    return requireFrom.resolve(`${CREATE_ANGARIKA}/package.json`);
  } catch {
    return null;
  }
}

/** Точки входа из манифеста: exports → main → bin → index.js. */
async function entryCandidates(manifestPath: string): Promise<string[]> {
  const packageDir = dirname(manifestPath);
  let parsed: unknown;
  try {
    parsed = await readJsonFile(manifestPath);
  } catch {
    return [];
  }

  const candidates: string[] = [];
  if (!isRecord(parsed)) return candidates;

  const exportsField = parsed.exports;
  if (typeof exportsField === 'string') {
    candidates.push(resolve(packageDir, exportsField));
  } else if (isRecord(exportsField)) {
    const dot = exportsField['.'];
    if (typeof dot === 'string') {
      candidates.push(resolve(packageDir, dot));
    } else if (isRecord(dot)) {
      for (const key of ['import', 'default', 'node']) {
        const value = dot[key];
        if (typeof value === 'string') candidates.push(resolve(packageDir, value));
      }
    }
  }

  const main = parsed.main;
  if (typeof main === 'string') candidates.push(resolve(packageDir, main));

  const bin = parsed.bin;
  if (typeof bin === 'string') {
    candidates.push(resolve(packageDir, bin));
  } else if (isRecord(bin)) {
    for (const value of Object.values(bin)) {
      if (typeof value === 'string') candidates.push(resolve(packageDir, value));
    }
  }

  candidates.push(join(packageDir, 'index.js'));

  return [...new Set(candidates)];
}

/**
 * createProject из create-angarika, если пакет резолвится и экспорт есть.
 *
 * `create-angarika` — runtime-зависимость CLI (dependencies), поэтому пакет
 * находится и у установленного из registry CLI, а не только в монорепе, где
 * он был devDependency. Первый кандидат — cwd пользователя: если он поставил
 * create-angarika сам, используется его версия.
 */
export async function loadCreateProject(cwd: string): Promise<CreateProjectFn | null> {
  const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

  for (const root of [cwd, packageRoot]) {
    const manifestPath = resolveCreateAngarikaManifest(root);
    if (manifestPath === null) continue;

    for (const candidate of await entryCandidates(manifestPath)) {
      if (!(await fileExists(candidate))) continue;

      try {
        const loaded = (await import(/* @vite-ignore */ pathToFileURL(candidate).href)) as Record<
          string,
          unknown
        >;
        const createProject = loaded.createProject;
        if (typeof createProject === 'function') return createProject as CreateProjectFn;
      } catch {
        // Кандидат не является ESM-модулем с нужным экспортом — пробуем следующий.
        continue;
      }
    }
  }

  return null;
}

export function createNewCommand(): Command {
  return defineCommand({
    name: 'new',
    description: 'Создать проект Angarika (делегируется create-angarika)',
    args: [
      {
        name: 'name',
        description: 'Имя проекта: "My App" или "my-app"',
        required: true,
      },
    ],
    options: [
      {
        name: 'dir',
        flags: ['--dir'],
        type: 'string',
        description: 'Каталог проекта (абсолютный или относительно cwd)',
      },
    ],
    run: async (context) => {
      const rawName = context.args[0] ?? '';
      const parts = sanitizeName(rawName);
      if (parts === null) {
        throw new UsageError(`new: недопустимое имя проекта "${rawName}"`);
      }

      const dirOption = context.options.dir;
      const target =
        typeof dirOption === 'string'
          ? resolve(context.cwd, dirOption)
          : resolve(context.cwd, parts.file);

      const createProject = await loadCreateProject(context.cwd);
      if (createProject === null) {
        throw new CliError(
          `${CREATE_ANGARIKA} не найден. Установите его своим менеджером (например, npm i -D ${CREATE_ANGARIKA}) ` +
            `или выполните npm create angarika@latest ${parts.file}.`,
        );
      }

      if (context.options['dry-run'] === true) {
        if (context.io.json) {
          context.io.outJson({
            command: 'new',
            dryRun: true,
            packageName: parts.file,
            target: displayPath(target, context.cwd),
          });
        } else {
          context.io.out(`would create ${parts.file} in ${displayPath(target, context.cwd)}`);
        }
        return 0;
      }

      let created: unknown;
      try {
        created = await createProject(rawName, target);
      } catch (error) {
        throw new CliError(`${CREATE_ANGARIKA}: ${errorMessage(error)}`);
      }

      const result = isRecord(created) ? created : {};
      const packageName = typeof result.packageName === 'string' ? result.packageName : parts.file;
      const createdTarget = typeof result.target === 'string' ? result.target : target;

      if (context.io.json) {
        context.io.outJson({
          command: 'new',
          dryRun: false,
          packageName,
          target: createdTarget,
        });
      } else {
        context.io.out(`created ${packageName} → ${displayPath(createdTarget, context.cwd)}`);
        context.io.out(
          `next: cd ${displayPath(createdTarget, context.cwd)}, установите зависимости и запустите dev`,
        );
      }

      return 0;
    },
  });
}
