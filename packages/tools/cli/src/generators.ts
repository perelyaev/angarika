import { CliError, ExitCode, errorMessage } from './errors.js';
import { importPackageModule, locateProjectPackage } from './packages.js';
import type { ProjectManifest } from './project.js';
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

/** Загрузка пакета-генератора проекта; любые проблемы — exit 3. */
export async function loadGenerator(
  fromDirs: readonly string[],
  kind: GeneratorKind,
): Promise<LoadedGenerator> {
  const spec = GENERATOR_SPECS[kind];
  const location = await locateProjectPackage(fromDirs, spec.packageName);

  if (location === null) {
    throw new CliError(
      `generate:${kind}: пакет ${spec.packageName} не найден в проекте. ` +
        `Установите его: npm i -D ${spec.packageName}`,
      ExitCode.NoConfig,
    );
  }

  const imported = await importPackageModule(location.entries);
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

  const location = await locateProjectPackage(fromDirs, 'zod');
  const imported = location === null ? null : await importPackageModule(location.entries);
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
