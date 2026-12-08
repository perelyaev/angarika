import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliError, ExitCode, errorMessage } from './errors.js';
import { fileExists, readJsonFile, type ProjectManifest } from './project.js';
import type { AngarikaConfig, RouteIR, ToJsonSchema } from './types.js';
import { isRecord } from './util.js';
export type GeneratorKind = 'client' | 'openapi' | 'mcp';

export interface GeneratorSpec {
  readonly kind: GeneratorKind;
  /** Пакет-генератор в зависимостях проекта. */
  readonly packageName: string;
  /** Чистая функция над IR, которую экспортирует пакет. */
  readonly exportName: string;
  /** Путь по умолчанию относительно каталога конфига. */
  readonly defaultOut: string;
  /** client пишет каталог файлов, openapi/mcp — один JSON-файл. */
  readonly output: 'directory' | 'file';
}

export const GENERATOR_SPECS: Readonly<Record<GeneratorKind, GeneratorSpec>> = {
  client: {
    kind: 'client',
    packageName: '@angarika/client-generator',
    exportName: 'generateClient',
    defaultOut: 'src/generated/client',
    output: 'directory',
  },
  openapi: {
    kind: 'openapi',
    packageName: '@angarika/openapi',
    exportName: 'generateOpenApi',
    defaultOut: 'openapi.json',
    output: 'file',
  },
  mcp: {
    kind: 'mcp',
    packageName: '@angarika/mcp',
    exportName: 'generateTools',
    defaultOut: 'mcp-tools.json',
    output: 'file',
  },
};

export interface LoadedGenerator {
  readonly spec: GeneratorSpec;
  /** Версия из package.json пакета (для отчёта), может быть неизвестна. */
  readonly version: string | null;
  readonly module: Record<string, unknown>;
}

export type GeneratedBundle =
  | { readonly output: 'directory'; readonly files: ReadonlyMap<string, string> }
  | { readonly output: 'file'; readonly content: string };

type RequireFn = ReturnType<typeof createRequire>;

function requireFrom(root: string): RequireFn {
  return createRequire(join(root, '__angarika_cli__.cjs'));
}

/** Кандидаты входа из манифеста: exports → main → bin → index.js. */
function entryCandidates(manifestPath: string, manifest: Record<string, unknown>): string[] {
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

interface PackageLocation {
  readonly entries: readonly string[];
  readonly version: string | null;
}

/**
 * package.json объявленного пакета в node_modules проекта (и его предков).
 * Явный обход, а не require.resolve: глобальный NODE_PATH (pnpm virtual store
 * при `pnpm -r test`) не должен делать вид, что пакета нет в проекте.
 */
async function findProjectPackageManifest(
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
 * exports-карт). Пакеты валидатора и генераторов никогда не берутся из
 * зависимостей самого CLI.
 */
async function locatePackage(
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
        `generate: не удалось прочитать package.json пакета ${packageName}: ${errorMessage(error)}`,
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

async function importFirstAvailable(entries: readonly string[]): Promise<{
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

/** Загрузка пакета-генератора проекта; любые проблемы — exit 3. */
export async function loadGenerator(
  fromDirs: readonly string[],
  kind: GeneratorKind,
): Promise<LoadedGenerator> {
  const spec = GENERATOR_SPECS[kind];
  const location = await locatePackage(fromDirs, spec.packageName);

  if (location === null) {
    throw new CliError(
      `generate:${kind}: пакет ${spec.packageName} не найден в проекте. ` +
        `Установите его: npm i -D ${spec.packageName}`,
      ExitCode.NoConfig,
    );
  }

  const imported = await importFirstAvailable(location.entries);
  if (imported.module === null) {
    throw new CliError(
      `generate:${kind}: не удалось загрузить ${spec.packageName}` +
        (imported.error === null ? '' : `: ${imported.error}`),
      ExitCode.NoConfig,
    );
  }

  if (typeof imported.module[spec.exportName] !== 'function') {
    throw new CliError(
      `generate:${kind}: ${spec.packageName} не экспортирует ${spec.exportName}() — ` +
        'проверьте версию пакета (нужен @angarika/* >= 1.0)',
      ExitCode.NoConfig,
    );
  }

  return { spec, version: location.version, module: imported.module };
}

/** Ленивый конвертер: схема нужна только если в IR есть schemas. */
export function createUnavailableConverter(kind: GeneratorKind): ToJsonSchema {
  return (): never => {
    throw new CliError(
      `generate:${kind}: для схем нужен конвертер Standard Schema → JSON Schema, но zod ` +
        'не найден в проекте. Установите zod >= 4 (npm i -D zod) или задайте ' +
        'generators.toJsonSchema в angarika.config.',
      ExitCode.NoConfig,
    );
  };
}

/**
 * Конвертер схем: function из конфига, иначе zod.toJSONSchema из проекта.
 * Ошибка возникает только при первом вызове, поэтому проект без schemas
 * генерируется без zod.
 */
export async function resolveToJsonSchema(
  config: AngarikaConfig,
  fromDirs: readonly string[],
  kind: GeneratorKind,
): Promise<ToJsonSchema> {
  const configured = config.generators?.toJsonSchema;
  if (configured !== undefined) return configured;

  const location = await locatePackage(fromDirs, 'zod');
  const imported = location === null ? null : await importFirstAvailable(location.entries);
  const toJSONSchema = imported?.module?.toJSONSchema;

  if (typeof toJSONSchema !== 'function') {
    return createUnavailableConverter(kind);
  }

  return (schema: unknown): Record<string, unknown> | null => {
    try {
      const json = (toJSONSchema as (input: unknown) => unknown)(schema);
      if (json === null) return null;
      if (!isRecord(json)) throw new TypeError('toJSONSchema вернул не объект');
      return json;
    } catch (error) {
      throw new CliError(
        `generate: конвертация схемы в JSON Schema упала: ${errorMessage(error)}. ` +
          'Проверьте, что схема — Standard Schema валидатора из проекта ' +
          '(или задайте generators.toJsonSchema).',
        ExitCode.NoConfig,
      );
    }
  };
}

function normalizeClientFiles(raw: unknown): ReadonlyMap<string, string> {
  if (!isRecord(raw)) {
    throw new TypeError('generateClient вернул не объект «имя файла → содержимое»');
  }

  const files = new Map<string, string>();
  for (const [name, content] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name)) {
      throw new TypeError(`generateClient вернул недопустимое имя файла: ${name}`);
    }
    if (typeof content !== 'string') {
      throw new TypeError(`generateClient: содержимое ${name} — не строка`);
    }

    files.set(name, content.endsWith('\n') ? content : `${content}\n`);
  }

  if (files.size === 0) throw new TypeError('generateClient не вернул ни одного файла');

  return new Map(
    [...files.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

function projectField(project: ProjectManifest | null, field: string): string | null {
  if (project === null) return null;

  const value = project.manifest[field];
  return typeof value === 'string' && value !== '' ? value : null;
}

function openApiInfo(
  config: AngarikaConfig,
  project: ProjectManifest | null,
): { title: string; version: string; description?: string } {
  const info = config.generators?.openapi;
  const description = info?.description;

  return {
    title: info?.title ?? projectField(project, 'name') ?? 'Angarika API',
    version: info?.version ?? projectField(project, 'version') ?? '1.0.0',
    ...(description === undefined || description === '' ? {} : { description }),
  };
}

export interface GenerateInput {
  readonly routes: readonly RouteIR[];
  readonly config: AngarikaConfig;
  readonly project: ProjectManifest | null;
  readonly toJsonSchema: ToJsonSchema;
}

/**
 * Вызов генератора и нормализация результата. Любое падение генератора —
 * exit 3 с actionable-сообщением: это ошибка зависимостей, а не приложения.
 */
export function runGenerator(generator: LoadedGenerator, input: GenerateInput): GeneratedBundle {
  const { spec } = generator;
  const fn = generator.module[spec.exportName];

  if (typeof fn !== 'function') {
    throw new CliError(
      `generate:${spec.kind}: ${spec.packageName} не экспортирует ${spec.exportName}()`,
      ExitCode.NoConfig,
    );
  }

  try {
    if (spec.kind === 'client') {
      const raw = (fn as (routes: readonly RouteIR[], options: object) => unknown)(input.routes, {
        toJsonSchema: input.toJsonSchema,
      });
      return { output: 'directory', files: normalizeClientFiles(raw) };
    }

    if (spec.kind === 'openapi') {
      const document = (fn as (routes: readonly RouteIR[], options: object) => unknown)(
        input.routes,
        { info: openApiInfo(input.config, input.project), toJsonSchema: input.toJsonSchema },
      );
      if (!isRecord(document)) throw new TypeError('generateOpenApi вернул не документ');

      return { output: 'file', content: `${JSON.stringify(document, null, 2)}\n` };
    }

    const tools = (fn as (routes: readonly RouteIR[], options: object) => unknown)(input.routes, {
      toJsonSchema: input.toJsonSchema,
      mutations: input.config.generators?.mutations === true,
    });
    if (!Array.isArray(tools)) throw new TypeError('generateTools вернул не массив');

    return { output: 'file', content: `${JSON.stringify(tools, null, 2)}\n` };
  } catch (error) {
    if (error instanceof CliError) throw error;

    throw new CliError(
      `generate:${spec.kind}: генератор ${spec.packageName} упал: ${errorMessage(error)}. ` +
        'Проверьте версию пакета и IR приложения (route:list).',
      ExitCode.NoConfig,
    );
  }
}
