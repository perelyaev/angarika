import { CliError } from '../errors.js';
import type { CommandContext, LoadedConfig } from '../types.js';

/** Конфиг гарантированно есть у команд с requiresConfig: иначе — ошибка кода. */
export function requireConfig(context: CommandContext): LoadedConfig {
  const config = context.config;
  if (config === null) {
    throw new CliError(
      `внутренняя ошибка: команда ${context.command} требует конфиг, но он не загружен`,
    );
  }

  return config;
}
