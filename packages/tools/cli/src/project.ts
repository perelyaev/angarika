import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { CliError } from './errors.js';
import { isRecord } from './util.js';

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

export interface ProjectManifest {
  readonly path: string;
  readonly dir: string;
  readonly manifest: Record<string, unknown>;
}

/** Файл существует и является обычным файлом. */
export async function fileExists(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);
    return stats.isFile();
  } catch {
    return false;
  }
}

/** Каталог существует (для артефактов генераторов). */
export async function directoryExists(path: string): Promise<boolean> {
  try {
    const stats = await stat(path);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

export async function readTextFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    throw new CliError(
      `не удалось прочитать ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** JSON проекта; битый JSON — внятная ошибка CLI (exit 1), а не stack trace. */
export async function readJsonFile(path: string): Promise<unknown> {
  const text = await readTextFile(path);

  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new CliError(
      `невалидный JSON в ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function readManifest(path: string): Promise<ProjectManifest> {
  const parsed = await readJsonFile(path);
  if (!isRecord(parsed)) throw new CliError(`package.json должен содержать объект: ${path}`);

  return { path, dir: dirname(path), manifest: parsed };
}

/**
 * tsconfig.json — JSONC: комментарии и висячие запятые легальны. Строки не
 * трогаем, поэтому пути/регэкспы в конфиге не портятся.
 */
export function parseJsonc(text: string): unknown {
  let output = '';
  let index = 0;
  let inString = false;

  while (index < text.length) {
    const char = text.charAt(index);

    if (inString) {
      output += char;

      if (char === '\\') {
        output += text.charAt(index + 1);
        index += 2;
        continue;
      }
      if (char === '"') inString = false;

      index += 1;
      continue;
    }

    if (char === '"') {
      inString = true;
      output += char;
      index += 1;
      continue;
    }

    if (char === '/' && text.charAt(index + 1) === '/') {
      const newline = text.indexOf('\n', index);
      if (newline === -1) break;
      index = newline;
      continue;
    }

    if (char === '/' && text.charAt(index + 1) === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1) break;
      index = end + 2;
      continue;
    }

    if (char === ',') {
      let next = index + 1;
      while (next < text.length && /\s/u.test(text.charAt(next))) next += 1;

      const following = text.charAt(next);
      if (following === '}' || following === ']') {
        index += 1;
        continue;
      }

      output += char;
      index += 1;
      continue;
    }

    output += char;
    index += 1;
  }

  return JSON.parse(output) as unknown;
}

/** Ближайший package.json вверх от каталога: граница проекта для doctor/scripts. */
export async function findProjectManifest(startDir: string): Promise<ProjectManifest | null> {
  let current = resolve(startDir);

  for (;;) {
    const candidate = join(current, 'package.json');
    if (await fileExists(candidate)) return readManifest(candidate);

    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export async function findUpFile(startDir: string, fileName: string): Promise<string | null> {
  let current = resolve(startDir);

  for (;;) {
    const candidate = join(current, fileName);
    if (await fileExists(candidate)) return candidate;

    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** dependencies + devDependencies + peerDependencies как один словарь диапазонов. */
export function readDependencies(
  manifest: Record<string, unknown>,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};

  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const section = manifest[field];
    if (!isRecord(section)) continue;

    for (const [name, version] of Object.entries(section)) {
      if (typeof version === 'string' && result[name] === undefined) result[name] = version;
    }
  }

  return result;
}

/** Версия установленного пакета из node_modules проекта; null — не установлен. */
export async function readInstalledVersion(
  projectDir: string,
  packageName: string,
): Promise<string | null> {
  const parts = packageName.split('/').filter((part) => part !== '');
  const manifestPath = join(projectDir, 'node_modules', ...parts, 'package.json');
  if (!(await fileExists(manifestPath))) return null;

  const parsed = await readJsonFile(manifestPath);
  if (!isRecord(parsed)) return null;

  return typeof parsed.version === 'string' ? parsed.version : null;
}

/** Есть ли в каталоге lock-файл любого поддерживаемого менеджера. */
export async function hasLockfile(directory: string): Promise<boolean> {
  const candidates = [
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'yarn.lock',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'bun.lockb',
    'bun.lock',
  ];

  for (const candidate of candidates) {
    if (await fileExists(join(directory, candidate))) return true;
  }

  return false;
}

/** Менеджер пакетов проекта по lock-файлам; по умолчанию npm. */
export async function detectPackageManager(projectDir: string): Promise<PackageManager> {
  const pnpm =
    (await fileExists(join(projectDir, 'pnpm-lock.yaml'))) ||
    (await fileExists(join(projectDir, 'pnpm-workspace.yaml')));
  if (pnpm) return 'pnpm';

  if (await fileExists(join(projectDir, 'yarn.lock'))) return 'yarn';

  const bun =
    (await fileExists(join(projectDir, 'bun.lockb'))) ||
    (await fileExists(join(projectDir, 'bun.lock')));
  if (bun) return 'bun';

  return 'npm';
}
