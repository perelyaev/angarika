import type { CliIo } from './io.js';

export type OptionType = 'boolean' | 'string';

/**
 * Декларация флага. `name` — канонический ключ в `CommandContext.options`
 * (например `dry-run`), `flags` — как флаг пишется в командной строке.
 */
export interface OptionSpec {
  readonly name: string;
  readonly flags: readonly string[];
  readonly type: OptionType;
  readonly description: string;
  readonly default?: string | boolean;
  readonly required?: boolean;
}

/** Декларация позиционного аргумента. Variadic-аргумент может быть только последним. */
export interface ArgSpec {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
  readonly variadic?: boolean;
}

export type ParsedOptions = Readonly<Record<string, string | boolean | undefined>>;

/** Конфиг проекта: `defineConfig({ app: './src/app.ts' })`. */
export interface AngarikaConfig {
  /** Путь к модулю приложения относительно файла конфига. */
  readonly app: string;
  /** Имя проекта для вывода; по умолчанию — имя из package.json. */
  readonly name?: string;
  readonly port?: number;
  readonly host?: string;
  /** Каталог `make:route`; по умолчанию `src/routes`. */
  readonly routesDir?: string;
  /** Каталог `make:middleware`; по умолчанию `src/middleware`. */
  readonly middlewareDir?: string;
  readonly doctor?: AngarikaDoctorConfig;
  readonly generators?: AngarikaGeneratorsConfig;
  /** База данных для `db:*`: драйвер, файл, каталоги миграций и сидов. */
  readonly database?: AngarikaDatabaseConfig;
  /** Durable-очередь для `queue:work`. */
  readonly queue?: AngarikaQueueConfig;
}

/**
 * Настройки `queue:work`: драйвер и пакет резолвятся из зависимостей проекта
 * (`sqlite` → `@angarika/queue-sqlite`); сам CLI их не тянет.
 */
export interface AngarikaQueueConfig {
  /** `sqlite` — единственный драйвер MVP. */
  readonly driver: 'sqlite';
  /** Файл SQLite относительно каталога конфига. */
  readonly filename: string;
  /** Модуль-обработчик относительно каталога конфига: handle(task), worker или default. */
  readonly handler: string;
  /** Имя очереди в общем файле; по умолчанию `default`. */
  readonly queue?: string;
  /** Окно резервирования задачи, мс (по умолчанию адаптера). */
  readonly visibilityTimeoutMs?: number;
  /** Сколько claim-ов выдерживает задача до DLQ. */
  readonly maxAttempts?: number;
  /** Пауза между пустыми claim-ами, мс. */
  readonly pollIntervalMs?: number;
  /** Сколько задач брать за один claim. */
  readonly batchSize?: number;
  /** Сколько `close()` ждёт in-flight задачи, мс. */
  readonly drainTimeoutMs?: number;
}

/**
 * Настройки `db:*`. Драйвер и его пакет резолвятся из зависимостей проекта:
 * `sqlite` → `@angarika/storage-sqlite`; сам CLI их не тянет.
 */
export interface AngarikaDatabaseConfig {
  /** `sqlite` — единственный драйвер MVP; без него `db:*` завершится exit 3. */
  readonly driver?: string;
  /** Файл SQLite относительно каталога конфига, либо `:memory:`. */
  readonly filename?: string;
  /** Каталог(и) миграций относительно каталога конфига; по умолчанию `migrations`. */
  readonly migrations?: string | readonly string[];
  /** Каталог(и) сидов относительно каталога конфига; по умолчанию `seeds`. */
  readonly seeds?: string | readonly string[];
  /** `PRAGMA busy_timeout` для SQLite, мс. */
  readonly busyTimeoutMs?: number;
}

export interface AngarikaDoctorConfig {
  /** Id проверок doctor, которые нужно пропустить. */
  readonly ignore?: readonly string[];
}

/** Конвертер Standard Schema → JSON Schema: zod v4 `toJSONSchema` по умолчанию. */
export type ToJsonSchema = (schema: unknown) => Record<string, unknown> | null;

export interface OpenApiInfoConfig {
  readonly title?: string;
  readonly version?: string;
  readonly description?: string;
}

/**
 * Настройки `generate:*`. Генераторы — это чистые функции из пакетов проекта;
 * CLI только загружает app, вызывает их и пишет/сверяет артефакты.
 */
export interface AngarikaGeneratorsConfig {
  /**
   * Конвертер схем для не-zod валидаторов. Если не задан, CLI ищет zod в
   * проекте и использует его `toJSONSchema` (zod >= 4).
   */
  readonly toJsonSchema?: ToJsonSchema;
  /** Куда писать `generate:client` (каталог); по умолчанию `src/generated/client`. */
  readonly clientOut?: string;
  /** Куда писать `generate:openapi` (файл); по умолчанию `openapi.json`. */
  readonly openapiOut?: string;
  /** Куда писать `generate:mcp` (файл); по умолчанию `mcp-tools.json`. */
  readonly mcpOut?: string;
  /** info OpenAPI; по умолчанию name/version из package.json проекта. */
  readonly openapi?: OpenApiInfoConfig;
  /** Write-инструменты в MCP: по умолчанию false (только чтение). */
  readonly mutations?: boolean;
}

/** Загруженный конфиг: сам конфиг, откуда он взят и база относительных путей. */
export interface LoadedConfig {
  readonly config: AngarikaConfig;
  /** Файл конфига или package.json с полем `angarika`. */
  readonly path: string;
  readonly kind: 'file' | 'package';
  /** Каталог, относительно которого разрешается `config.app` и каталоги make. */
  readonly dir: string;
  /** true — путь задан явно (--config/ANGARIKA_CONFIG), не поиском вверх. */
  readonly explicit: boolean;
}

export interface GuardInfoIR {
  readonly name: string;
  readonly roles?: readonly string[];
}

/** Минимальная структурная форма IR-роута: CLI не зависит от @angarika/core. */
export interface RouteIR {
  readonly method: string;
  readonly path: string;
  readonly description?: string;
  readonly guards?: readonly GuardInfoIR[];
  /** Схемы Standard Schema; нужны генераторам, список маршрутов их не показывает. */
  readonly schemas?: {
    readonly body?: unknown;
    readonly query?: unknown;
    readonly headers?: unknown;
    readonly response?: unknown;
  };
  /** Коды ошибок маршрута: попадают в клиент. */
  readonly errors?: readonly string[];
}

/** Любой объект приложения с IR: App из @angarika/core подходит структурно. */
export interface AppLike {
  routes(): readonly RouteIR[];
  hasWebSocketRoutes?(): boolean;
}

export interface LoadedApp {
  readonly app: AppLike;
  readonly modulePath: string;
  readonly exportName: 'createApp' | 'app' | 'default';
}

/**
 * Контекст выполнения команды. `loadConfig`/`loadApp` мемоизированы и
 * бросают, если команда не объявила `requiresConfig`.
 */
export interface CommandContext {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: ParsedOptions;
  readonly cwd: string;
  readonly io: CliIo;
  readonly signal: AbortSignal;
  /** Окружение процесса: настройки БД можно задать env-переменными. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: LoadedConfig | null;
  loadConfig(): Promise<LoadedConfig>;
  loadApp(): Promise<LoadedApp>;
}

export interface Command {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly description: string;
  readonly args?: readonly ArgSpec[];
  readonly options?: readonly OptionSpec[];
  /** Команде нужен конфиг: без него discovery завершится exit 3. */
  readonly requiresConfig?: boolean;
  /** Команда зарегистрирована, но появится в следующем релизе. */
  readonly planned?: boolean;
  readonly run: (context: CommandContext) => number | Promise<number>;
}

/** Типизированный конструктор команды: сохраняет вывод типа для внешних плагинов. */
export function defineCommand<T extends Command>(command: T): T {
  return command;
}

/**
 * Конфиг-хелпер: единственное место, где проект объявляет CLI, что считать
 * приложением. Валидирует `app` уже в момент создания конфига.
 */
export function defineConfig(config: AngarikaConfig): AngarikaConfig {
  if (typeof config.app !== 'string' || config.app.trim() === '') {
    throw new TypeError('angarika config: поле "app" должно быть непустой строкой');
  }

  return config;
}
