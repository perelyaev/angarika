/**
 * Публичный API @angarika/cli.
 *
 * Стабильный контракт (contractVersion 1): defineCommand, defineConfig,
 * Command/CommandContext/OptionSpec/ArgSpec, CommandRegistry и коды выхода.
 * Всё остальное — внутренние модули, их импорт не гарантирует совместимость.
 */
export { contractVersion } from './contract.js';
export { CliError, ConfigNotFoundError, ExitCode, UsageError } from './errors.js';
export type { ExitCodeValue } from './errors.js';
export { CommandRegistry } from './registry.js';
export { runCli } from './run.js';
export type { RunCliOptions } from './run.js';
export { defineCommand, defineConfig } from './types.js';
export type {
  AngarikaConfig,
  AngarikaDatabaseConfig,
  AngarikaDoctorConfig,
  AngarikaGeneratorsConfig,
  AngarikaQueueConfig,
  AppLike,
  ArgSpec,
  Command,
  CommandContext,
  GuardInfoIR,
  LoadedApp,
  LoadedConfig,
  OpenApiInfoConfig,
  OptionSpec,
  ParsedOptions,
  RouteIR,
  ToJsonSchema,
} from './types.js';
