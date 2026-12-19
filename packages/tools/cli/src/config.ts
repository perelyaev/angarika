import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CliError, ConfigNotFoundError, ExitCode, errorMessage } from './errors.js';
import { findTopLevelServerStart, stripCommentsAndStrings } from './scan.js';
import type {
  AngarikaConfig,
  AngarikaDatabaseConfig,
  AngarikaDoctorConfig,
  AngarikaGeneratorsConfig,
  AngarikaQueueConfig,
  AppLike,
  LoadedApp,
  LoadedConfig,
  OpenApiInfoConfig,
  ToJsonSchema,
} from './types.js';
import { displayPath, isRecord } from './util.js';
import { fileExists } from './project.js';

export const CONFIG_FILE_NAMES = [
  'angarika.config.ts',
  'angarika.config.mjs',
  'angarika.config.js',
] as const;

export const CONFIG_ENV_VAR = 'ANGARIKA_CONFIG';
export const PACKAGE_JSON_FIELD = 'angarika';

/** Модульный загрузчик подменяем: тесты и встраивание не должны зависеть от Vite. */
export type ModuleImporter = (url: string) => Promise<Record<string, unknown>>;

const TYPESCRIPT_ENTRY = /\.(?:ts|tsx|mts|cts)$/u;
let tsxRegistered: Promise<void> | undefined;

/** Регистрирует tsx-хуки один раз; модуль остаётся нормальным ESM-namespace. */
async function ensureTsx(): Promise<void> {
  tsxRegistered ??= (async () => {
    const { register } = await import('tsx/esm/api');
    register();
  })();
  await tsxRegistered;
}

/** Ошибки резолва/TS-синтаксиса, ради которых стоит повторить импорт через tsx. */
function isResolutionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return (
    code === 'ERR_MODULE_NOT_FOUND' ||
    code === 'ERR_UNKNOWN_FILE_EXTENSION' ||
    code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX' ||
    code === 'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING' ||
    error.message.includes('Cannot find module')
  );
}

/**
 * TS-входы грузятся только через tsx: Node type-stripping не резолвит
 * `./x.js` → `./x.ts`. Раньше fallback запускался после неудачного нативного
 * импорта, из-за чего модуль с побочными эффектами исполнялся дважды, а
 * настоящая ошибка зависимости маскировалась ошибкой резолва.
 */
export const defaultModuleImporter: ModuleImporter = async (url) => {
  if (TYPESCRIPT_ENTRY.test(new URL(url).pathname)) {
    // TS-вход грузится хук-регистрацией tsx: namespace остаётся обычным ESM,
    // поэтому `export default` и `export const config` видны без интеропа.
    await ensureTsx();
    return normalizeImported(
      url,
      (await import(/* @vite-ignore */ url)) as Record<string, unknown>,
    );
  }

  try {
    return await normalizeImported(
      url,
      (await import(/* @vite-ignore */ url)) as Record<string, unknown>,
    );
  } catch (error) {
    // .js/.mjs может импортировать локальный TS (`./dep.js` → `dep.ts`);
    // повторяем только на ошибках резолва/синтаксиса, не на рантайм-сбое.
    if (!isResolutionError(error)) throw error;
    await ensureTsx();
    return normalizeImported(
      url,
      (await import(/* @vite-ignore */ url)) as Record<string, unknown>,
    );
  }
};

/**
 * tsx компилирует `.ts` в CJS, если package.json проекта не объявляет ESM.
 * Тогда `import()` добавляет ключ `module.exports`, а `default` становится
 * обёрткой `{ default: X }` (для default-экспорта) или `{ config }`/`{ app }`
 * (для named). Разворачиваем ровно эту обёртку: ESM-namespace не трогаем, а
 * пользовательский объект с собственным полем `default` остаётся как есть —
 * теряется только технический слой.
 */
async function normalizeImported(
  url: string,
  module: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let source: string;
  try {
    source = await readFile(fileURLToPath(url), 'utf8');
  } catch {
    return module;
  }

  const code = stripCommentsAndStrings(source);
  // Нативный CJS-модуль отдаёт `default = module.exports`; это пользовательский
  // экспорт, а не техническая обёртка tsx, поэтому не трогаем его.
  if (isCommonJsStyle(code) && !EXPORTS_DEFAULT_STYLE.test(code)) {
    // CJS-зеркало ESM default: `module.exports = { default: X }`.
    const inner = module.default;
    if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
      const keys = Object.keys(inner);
      const mirrored = (inner as Record<string, unknown>).default;
      if (keys.length === 1 && keys[0] === 'default' && typeof mirrored === 'object') {
        return { default: mirrored };
      }
    }
    return module;
  }
  return normalizeCjsInterop(module);
}

const COMMONJS_STYLE = /(?:^|[^\w$.])module\.exports\s*=|\bexports\.[A-Za-z_$][\w$]*\s*=/mu;
const EXPORTS_DEFAULT_STYLE = /(?:^|[^\w$.])exports\.default\s*=/mu;

function isCommonJsStyle(source: string): boolean {
  return COMMONJS_STYLE.test(source);
}

function normalizeCjsInterop(module: Record<string, unknown>): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(module, 'module.exports')) return module;

  const inner = module.default;
  const named = { ...module };
  delete named['module.exports'];
  if (typeof inner !== 'object' || inner === null) return named;

  const wrapper = inner as Record<string, unknown>;
  const { default: userDefault, ...innerNamed } = wrapper;
  const merged = { ...named, ...innerNamed };

  if (Object.prototype.hasOwnProperty.call(wrapper, 'default')) {
    return { ...merged, default: userDefault };
  }

  // Named-экспорт без default: обёртку `default` убираем, чтобы выбор
  // `loaded.default ?? loaded.config` не брал её вместо `config`.
  delete merged.default;
  return merged;
}

export interface ConfigLocation {
  readonly path: string;
  readonly kind: 'file' | 'package';
  /** true — путь задан --config/ANGARIKA_CONFIG, а не найден поиском. */
  readonly explicit: boolean;
}

export interface DiscoverConfigOptions {
  readonly cwd: string;
  readonly explicitPath?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

function* ancestors(start: string): Generator<string> {
  let current = resolve(start);

  for (;;) {
    yield current;
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

async function locationFromExplicit(path: string, cwd: string): Promise<ConfigLocation> {
  const resolved = isAbsolute(path) ? path : resolve(cwd, path);

  if (!(await fileExists(resolved))) {
    throw new ConfigNotFoundError(`конфиг не найден: ${path} (${resolved})`);
  }

  return { path: resolved, kind: 'file', explicit: true };
}

/**
 * Discovery: --config → ANGARIKA_CONFIG → angarika.config.{ts,mjs,js} вверх от
 * cwd → ближайший package.json с полем `angarika`. Иначе ConfigNotFoundError
 * (exit 3) с перечнем проверенных мест.
 */
export async function discoverConfig(options: DiscoverConfigOptions): Promise<ConfigLocation> {
  const { cwd } = options;

  if (typeof options.explicitPath === 'string' && options.explicitPath.trim() !== '') {
    return locationFromExplicit(options.explicitPath, cwd);
  }

  const fromEnv = options.env?.[CONFIG_ENV_VAR];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return locationFromExplicit(fromEnv, cwd);
  }

  for (const directory of ancestors(cwd)) {
    for (const name of CONFIG_FILE_NAMES) {
      const candidate = join(directory, name);
      if (await fileExists(candidate)) {
        return { path: candidate, kind: 'file', explicit: false };
      }
    }
  }

  for (const directory of ancestors(cwd)) {
    const candidate = join(directory, 'package.json');
    if (!(await fileExists(candidate))) continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(candidate, 'utf8')) as unknown;
    } catch (error) {
      throw new CliError(`невалидный JSON в ${candidate}: ${errorMessage(error)}`);
    }

    if (isRecord(parsed) && PACKAGE_JSON_FIELD in parsed) {
      return { path: candidate, kind: 'package', explicit: false };
    }
  }

  throw new ConfigNotFoundError(
    `angarika-конфиг не найден в ${cwd} и выше. Создайте angarika.config.ts ` +
      '(defineConfig({ app: "./src/app.ts" })), задайте ANGARIKA_CONFIG или --config.',
  );
}

function normalizeDoctor(raw: Record<string, unknown>): AngarikaDoctorConfig {
  const ignore = Array.isArray(raw.ignore)
    ? raw.ignore.filter((item): item is string => typeof item === 'string')
    : [];

  return { ignore };
}

function normalizeOpenApiInfo(raw: Record<string, unknown>): OpenApiInfoConfig {
  return {
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
    ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
  };
}

function normalizeGenerators(raw: Record<string, unknown>): AngarikaGeneratorsConfig {
  return {
    ...(typeof raw.toJsonSchema === 'function'
      ? { toJsonSchema: raw.toJsonSchema as ToJsonSchema }
      : {}),
    ...(typeof raw.clientOut === 'string' ? { clientOut: raw.clientOut } : {}),
    ...(typeof raw.openapiOut === 'string' ? { openapiOut: raw.openapiOut } : {}),
    ...(typeof raw.mcpOut === 'string' ? { mcpOut: raw.mcpOut } : {}),
    ...(isRecord(raw.openapi) ? { openapi: normalizeOpenApiInfo(raw.openapi) } : {}),
    ...(typeof raw.mutations === 'boolean' ? { mutations: raw.mutations } : {}),
  };
}

/** Строка или массив строк; пустые элементы отбрасываются. */
function normalizePathList(value: unknown): string | readonly string[] | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value;

  if (Array.isArray(value)) {
    const items = value.filter(
      (item): item is string => typeof item === 'string' && item.trim() !== '',
    );
    return items.length === 0 ? undefined : items;
  }

  return undefined;
}

function normalizeDatabase(raw: Record<string, unknown>): AngarikaDatabaseConfig {
  const rawTimeout = raw.busyTimeoutMs;
  let busyTimeoutMs: number | undefined;

  if (rawTimeout !== undefined) {
    if (typeof rawTimeout !== 'number' || !Number.isSafeInteger(rawTimeout) || rawTimeout < 0) {
      throw new CliError(
        'angarika config: database.busyTimeoutMs должен быть неотрицательным целым',
      );
    }
    busyTimeoutMs = rawTimeout;
  }

  const migrations = normalizePathList(raw.migrations);
  const seeds = normalizePathList(raw.seeds);

  return {
    ...(typeof raw.driver === 'string' && raw.driver.trim() !== '' ? { driver: raw.driver } : {}),
    ...(typeof raw.filename === 'string' && raw.filename.trim() !== ''
      ? { filename: raw.filename }
      : {}),
    ...(migrations === undefined ? {} : { migrations }),
    ...(seeds === undefined ? {} : { seeds }),
    ...(busyTimeoutMs === undefined ? {} : { busyTimeoutMs }),
  };
}

function normalizeQueueNumber(
  raw: Record<string, unknown>,
  field: keyof AngarikaQueueConfig,
  allowZero = false,
): number | undefined {
  const value = raw[field];
  if (value === undefined) return undefined;

  const minimum = allowZero ? 0 : 1;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new CliError(
      `angarika config: queue.${field} должен быть целым числом >= ${String(minimum)}`,
      ExitCode.NoConfig,
    );
  }

  return value;
}

function normalizeQueue(raw: Record<string, unknown>): AngarikaQueueConfig {
  if (raw.driver !== 'sqlite') {
    throw new CliError(
      'angarika config: queue.driver — поддерживается только "sqlite"',
      ExitCode.NoConfig,
    );
  }

  const filename = raw.filename;
  if (typeof filename !== 'string' || filename.trim() === '') {
    throw new CliError(
      'angarika config: queue.filename — непустая строка (например "./data/queue.sqlite")',
      ExitCode.NoConfig,
    );
  }

  const handler = raw.handler;
  if (typeof handler !== 'string' || handler.trim() === '') {
    throw new CliError(
      'angarika config: queue.handler — непустая строка (например "./src/queue-worker.ts")',
      ExitCode.NoConfig,
    );
  }

  const queue = raw.queue;
  if (queue !== undefined && (typeof queue !== 'string' || queue.trim() === '')) {
    throw new CliError('angarika config: queue.queue — непустое имя очереди', ExitCode.NoConfig);
  }

  const visibilityTimeoutMs = normalizeQueueNumber(raw, 'visibilityTimeoutMs');
  const maxAttempts = normalizeQueueNumber(raw, 'maxAttempts');
  const pollIntervalMs = normalizeQueueNumber(raw, 'pollIntervalMs');
  const batchSize = normalizeQueueNumber(raw, 'batchSize');
  const drainTimeoutMs = normalizeQueueNumber(raw, 'drainTimeoutMs', true);

  return {
    driver: 'sqlite',
    filename,
    handler,
    ...(queue === undefined ? {} : { queue }),
    ...(visibilityTimeoutMs === undefined ? {} : { visibilityTimeoutMs }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
    ...(batchSize === undefined ? {} : { batchSize }),
    ...(drainTimeoutMs === undefined ? {} : { drainTimeoutMs }),
  };
}

function normalizeConfig(raw: Record<string, unknown>, source: string): AngarikaConfig {
  const app = raw.app;
  if (typeof app !== 'string' || app.trim() === '') {
    throw new CliError(`angarika config (${source}): поле "app" должно быть непустой строкой`);
  }

  if (raw.queue !== undefined && !isRecord(raw.queue)) {
    throw new CliError('angarika config: queue должен быть объектом', ExitCode.NoConfig);
  }

  return {
    app,
    ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
    ...(typeof raw.port === 'number' ? { port: raw.port } : {}),
    ...(typeof raw.host === 'string' ? { host: raw.host } : {}),
    ...(typeof raw.routesDir === 'string' ? { routesDir: raw.routesDir } : {}),
    ...(typeof raw.middlewareDir === 'string' ? { middlewareDir: raw.middlewareDir } : {}),
    ...(isRecord(raw.doctor) ? { doctor: normalizeDoctor(raw.doctor) } : {}),
    ...(isRecord(raw.generators) ? { generators: normalizeGenerators(raw.generators) } : {}),
    ...(isRecord(raw.database) ? { database: normalizeDatabase(raw.database) } : {}),
    ...(isRecord(raw.queue) ? { queue: normalizeQueue(raw.queue) } : {}),
  };
}

async function importConfigModule(path: string, importer: ModuleImporter): Promise<AngarikaConfig> {
  let loaded: Record<string, unknown>;
  try {
    loaded = await importer(pathToFileURL(path).href);
  } catch (error) {
    throw new CliError(`angarika config: не удалось загрузить ${path}: ${errorMessage(error)}`);
  }

  // Нативный CJS кладёт `module.exports` в `default`, и при `exports.config`
  // это зеркало, а не сам конфиг. Именованный `config` приоритетнее.
  const namedConfig = loaded.config;
  let exported: unknown =
    isRecord(namedConfig) || typeof namedConfig === 'function' ? namedConfig : loaded.default;
  if (typeof exported === 'function') {
    exported = await (exported as () => unknown)();
  }

  if (!isRecord(exported)) {
    throw new CliError(
      `angarika config (${path}): экспортируйте объект конфига (default или config)`,
    );
  }

  return normalizeConfig(exported, path);
}

/** Загрузка конфига из найденного места. Ошибки загрузки — exit 1. */
export async function loadConfig(
  location: ConfigLocation,
  importer: ModuleImporter = defaultModuleImporter,
): Promise<LoadedConfig> {
  if (location.kind === 'package') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(location.path, 'utf8')) as unknown;
    } catch (error) {
      throw new CliError(`невалидный package.json ${location.path}: ${errorMessage(error)}`);
    }

    const field = isRecord(parsed) ? parsed[PACKAGE_JSON_FIELD] : undefined;

    if (typeof field === 'string') {
      const configPath = resolve(dirname(location.path), field);
      if (!(await fileExists(configPath))) {
        throw new ConfigNotFoundError(`package.json → angarika: конфиг не найден: ${configPath}`);
      }

      return {
        config: await importConfigModule(configPath, importer),
        path: configPath,
        kind: 'file',
        dir: dirname(configPath),
        explicit: location.explicit,
      };
    }

    if (isRecord(field)) {
      return {
        config: normalizeConfig(field, `${location.path}#angarika`),
        path: location.path,
        kind: 'package',
        dir: dirname(location.path),
        explicit: location.explicit,
      };
    }

    throw new CliError(
      `package.json → angarika: ожидается объект конфига или путь к файлу конфига`,
    );
  }

  return {
    config: await importConfigModule(location.path, importer),
    path: location.path,
    kind: 'file',
    dir: dirname(location.path),
    explicit: location.explicit,
  };
}

function pickAppExport(
  loaded: Record<string, unknown>,
): { readonly app: unknown; readonly exportName: LoadedApp['exportName'] } | null {
  const createApp = loaded.createApp;
  if (typeof createApp === 'function') {
    return { app: createApp, exportName: 'createApp' };
  }

  if (loaded.app !== undefined) return { app: loaded.app, exportName: 'app' };
  if (loaded.default !== undefined) return { app: loaded.default, exportName: 'default' };

  return null;
}

/**
 * Загрузка app-модуля без server-модуля: CLI импортирует только app и сразу
 * отказывается работать, если тот запускает сервер на верхнем уровне.
 */
export async function loadApp(
  loaded: LoadedConfig,
  importer: ModuleImporter = defaultModuleImporter,
): Promise<LoadedApp> {
  const appPath = resolve(loaded.dir, loaded.config.app);

  if (!(await fileExists(appPath))) {
    throw new CliError(
      `app-модуль не найден: ${appPath} (проверьте "app" в ${displayPath(loaded.path, loaded.dir)})`,
    );
  }

  let source: string;
  try {
    source = await readFile(appPath, 'utf8');
  } catch (error) {
    throw new CliError(`не удалось прочитать app-модуль ${appPath}: ${errorMessage(error)}`);
  }

  const serverStart = findTopLevelServerStart(source);
  if (serverStart !== null) {
    throw new CliError(
      `app-модуль ${displayPath(appPath, loaded.dir)}:${String(serverStart.line)} запускает ` +
        `сервер на верхнем уровне (${serverStart.kind}). Уберите запуск в src/server.ts: ` +
        'route:list и doctor не должны поднимать сервер.',
    );
  }

  let module: Record<string, unknown>;
  try {
    module = await importer(pathToFileURL(appPath).href);
  } catch (error) {
    throw new CliError(`app-модуль ${appPath} упал при импорте: ${errorMessage(error)}`);
  }

  const picked = pickAppExport(module);
  if (picked === null) {
    throw new CliError(
      `app-модуль ${appPath}: экспортируйте createApp(), app или default ` +
        '(объект с методом routes()).',
    );
  }

  const app =
    picked.exportName === 'createApp' || typeof picked.app === 'function'
      ? await (picked.app as () => unknown)()
      : picked.app;

  if (!isRecord(app) || typeof app.routes !== 'function') {
    throw new CliError(
      `app-модуль ${appPath}: createApp()/app должен возвращать объект с routes() — ` +
        'это источник IR для route:list.',
    );
  }

  return {
    app: app as unknown as AppLike,
    modulePath: appPath,
    exportName: picked.exportName,
  };
}
