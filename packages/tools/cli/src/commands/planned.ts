import { CliError } from '../errors.js';
import { defineCommand, type Command } from '../types.js';

/**
 * Зарезервированные команды генераторов: реестр уже знает их имена, help
 * показывает их как planned, а вызов завершается внятно (exit 1), а не
 * «unknown command».
 */
export function createPlannedCommand(name: string, description: string): Command {
  return defineCommand({
    name,
    description,
    planned: true,
    run(): number {
      throw new CliError(
        `команда ${name} появится в следующем релизе. Сейчас генераторы доступны ` +
          'как библиотеки: @angarika/client-generator, @angarika/openapi, @angarika/mcp.',
      );
    },
  });
}
