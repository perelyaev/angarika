import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliError, ExitCode, errorMessage } from './errors.js';
import { fileExists, readJsonFile } from './project.js';
import { isRecord } from './util.js';

type RequireFn = ReturnType<typeof createRequire>;

export interface PackageLocation {
  readonly entries: readonly string[];
  readonly version: string | null;
}

function requireFrom(root: string): RequireFn {
  return createRequire(join(root, '__angarika_cli__.cjs'));
}

/** Кандидаты входа из манифеста: exports → main → bin → index.js. */
export function entryCandidates(
  manifestPath: string,
  manifest: Record<string, unknown>,
): string[] {
  const packageDir = dirname(manifestPath);
  const candidates: string[] = [];

  const exportsField = manifest.exports;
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

  const main = manifest.main;
  if (typeof main === 'string') candidates.push(resolve(packageDir, main));

  const bin = manifest.bin;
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
 * package.json объявленного пакета в node_modules проекта (и его предков).
 * Явный обход, а не require.resolve: глобальный NODE_PATH (pnpm virtual store
 * при `pnpm -r test`) не должен делать вид, что пакета нет в проекте.
 */
export async function findProjectPackageManifest(
  root: string,
  packageName: string,
): Promise<string | null> {
  const parts = packageName.split('/').filter((part) => part !== '');
  let current = resolve(root);

  for (;;) {
    const candidate = join(current, 'node_modules', ...parts, 'package.json');
    if (await fileExists(candidate)) return candidate;

    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Резолв пакета из проекта: сначала убеждаемся, что пакет объявлен в
 * node_modules проекта, затем createRequire даёт фактический вход (с учётом
 * exports-карт). Пакеты проекта никогда не берутся из зависимостей CLI.
 */
export async function locateProjectPackage(
  fromDirs: readonly string[],
  packageName: string,
): Promise<PackageLocation | null> {
  for (const root of fromDirs) {
    const manifestPath = await findProjectPackageManifest(root, packageName);
    if (manifestPath === null) continue;

    let parsed: unknown;
    try {
      parsed = await readJsonFile(manifestPath);
    } catch (error) {
      throw new CliError(
        `не удалось прочитать package.json пакета ${packageName}: ${errorMessage(error)}`,
        ExitCode.NoConfig,
      );
    }

    if (!isRecord(parsed)) continue;

    const entries = new Set<string>();
    let requireFromRoot: RequireFn | null;
    try {
      requireFromRoot = requireFrom(root);
    } catch {
      requireFromRoot = null;
    }

    if (requireFromRoot !== null) {
      try {
        entries.add(requireFromRoot.resolve(packageName));
      } catch {
        // exports-карта не даёт require-вход — останутся кандидаты из манифеста.
      }
    }

    for (const candidate of entryCandidates(manifestPath, parsed)) entries.add(candidate);

    return {
      entries: [...entries],
      version: typeof parsed.version === 'string' ? parsed.version : null,
    };
  }

  return null;
}

/** Импорт первого существующего входа: ошибки собираются, а не теряются. */
export async function importPackageModule(entries: readonly string[]): Promise<{
  readonly module: Record<string, unknown> | null;
  readonly error: string | null;
}> {
  let lastError: string | null = null;

  for (const candidate of entries) {
    if (!(await fileExists(candidate))) continue;

    try {
      const module = (await import(/* @vite-ignore */ pathToFileURL(candidate).href)) as Record<
        string,
        unknown
      >;
      return { module, error: null };
    } catch (error) {
      lastError = errorMessage(error);
    }
  }

  return { module: null, error: lastError };
}
